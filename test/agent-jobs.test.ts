// The agent's tools that run a whole job in one step: the folder they leave, what they answer, and what they refuse. Invented sheets only.
import { afterAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeCall } from "../bridge/route";
import { numbersIn, percentSaid, sizeSaid, typedSize } from "../src/agent/askedAmounts";
import { forgetCutSheets } from "../src/agent/cutTools";
import { forgetAgentFiles } from "../src/agent/fileTools";
import { writingRulesFor } from "../src/agent/instructions";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { run } from "../src/cli/run";
import { pdfOpener } from "../src/state/pdfFile";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { OAK, cutSheet } from "./cutSheets";
import { wall } from "./holeSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
const dir = mkdtempSync(join(tmpdir(), "agent-jobs-"));
afterAll(() => {
  pdfOpener.open = open;
  rmSync(dir, { recursive: true, force: true });
});
const store = () => useDocumentStore.getState();
// Nobody is at the window, as in a night run.
const host: AgentHost = { confirm: async () => false, zoomFit: () => {}, renderPng: async () => ({ png: new Uint8Array(), bbox: null }) };
const wire = (v: unknown) => JSON.parse(JSON.stringify(v));
const call = async (name: string, args: object) => JSON.parse((await routeCall({ call: async (n, a) => wire(await runAgentTool(n, wire(a), host)) }, dir, name, args)).text);
const read = (...p: string[]) => readFileSync(join(dir, ...p));
const zipped = (...p: string[]) => Object.entries(unzipSync(new Uint8Array(read(...p)))).map(([n, d]) => [n, strFromU8(d)] as const);
beforeEach(() => {
  store().load(newDocument());
  forgetAgentFiles();
  forgetCutSheets();
});
writeFileSync(join(dir, "wall.pdf"), pdfOf(cutSheet()));
writeFileSync(join(dir, "holes.pdf"), wall());

test("amounts are found in what somebody writes", () => {
  expect(numbersIn('add 2 1/2" and 1½ in, or 3/8, then 62x196')).toEqual([2.5, 1.5, 0.375, 62, 196]);
  expect(numbersIn("one and a half inches, a quarter")).toEqual([1.5, 0.25]);
  expect(sizeSaid(50.8, "two inches on every side")).toBe(true);
  expect(sizeSaid(25.4, "two inches on every side")).toBe(false);
  expect(sizeSaid(5 * 304.8, "sheets are 5 feet wide")).toBe(true);
  expect(sizeSaid(0, "no folds")).toBe(true);
  expect(sizeSaid(0, "folded edges")).toBe(false);
  expect(percentSaid(10, "10% waste")).toBe(true);
  expect(typedSize("2 in")).toBeCloseTo(50.8);
  expect(typedSize("2")).toBeNull();
  expect(typedSize(2)).toBeNull();
});

test("a cut list job in one call: every file, the drawing and its cutting files", async () => {
  const r = await call("run_cut_list_job", { path: "wall.pdf", color: "oak", asked: "Cut list for the oak panels, 1 inch folds on every side. Cutting files too.", fold: "1 in", cuts: true });
  expect(Object.keys(r)[0]).toBe("status");
  expect(r).toMatchObject({ folder: "wall oak job", colors: [{ color: "PANEL COLOR A: OAK", panels: 15 }], notInThisJob: ["PANEL COLOR B: SLATE GRAY"], rules: { fold: "1 in" } });
  expect(r.questions.join()).toContain("full sheets");
  expect(r.questions.join()).not.toContain("Do the panel edges fold back");
  expect((r.waiting.first ?? r.waiting)[0]).toBe("All 15 panels wait for an answer.");
  expect(r.tellUser).toContain("only the user releases panels");
  expect(r.tellUser).toContain("nobody has checked");
  expect(r.openNow).toContain("Drawing.tcad");
  for (const f of [...r.files, "job.json"]) expect(existsSync(join(dir, "wall oak job", f))).toBe(true);
  expect(r.files).toEqual(expect.arrayContaining(["Read this first.txt", "Questions to send.txt", "Cutting files.zip", "Drawing.tcad"]));
  const files = zipped("wall oak job", "Cutting files.zip");
  expect(files.filter(([n]) => n.endsWith(".dxf")).length).toBe(r.cuttingFiles.files);
  expect(store().doc.entities.length).toBeGreaterThan(15);
  expect(store().isDirty()).toBe(false);
});

test("a second fold only as the user gives it", async () => {
  const ask = (asked: string, more: object) => call("run_cut_list_job", { path: "wall.pdf", color: "oak", folder: "twice", asked, fold: "1 in", cuts: true, ...more });
  await expect(ask("Oak panels, 1 inch folds on every side", { second: "1 in" })).rejects.toThrow(/second/);
  const r = await ask("Oak panels, 1 inch returns with a second leg of 1/2 inch", { second: "1/2 in" });
  expect(r.rules).toMatchObject({ fold: "1 in", second: "1/2 in" });
  const dxf = zipped("twice", "Cutting files.zip").filter(([n]) => n.endsWith(".dxf"));
  expect(dxf.every(([, text]) => text.split("VGROOVE").length > 8)).toBe(true);
});

test("a color without a name keeps its folds in the cutting files", async () => {
  const gray = "#99a3ad";
  const r = await call("run_cut_list_job", { path: "wall.pdf", color: gray, asked: `${gray} panels, two inches on every side for the folds, cutting files`, fold: "2 in", cuts: true });
  expect(r.cuttingFiles.check.join()).not.toContain("Nobody has said whether edges fold back");
  // 60" x 36" and two inches on every side.
  const [, dxf] = zipped(r.folder, "Cutting files.zip").find(([n]) => n.endsWith(".dxf"))!;
  const xs = [...dxf.slice(dxf.indexOf("ENTITIES")).split("OBJECTS")[0].matchAll(/^ *10\r?\n *(-?[\d.]+)/gm)].map((m) => +m[1]);
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(64);
});

test("the job goes on after an answer: numbers stay, the folder has only what counts", async () => {
  const args = { path: "wall.pdf", color: "oak", folder: "my oak" };
  const one = await call("run_cut_list_job", { ...args, asked: "Oak panels and their cutting files, please.", cuts: true });
  const no = +one.questions.find((q: string) => q.includes("full sheets")).split(".")[0];
  const sizes = zipped("my oak", "Cutting files.zip").map(([n]) => n);
  const two = await call("run_cut_list_job", { ...args, asked: "They fold back 1 inch.", fold: "1 in", answered: [no] });
  expect(two.rules).toMatchObject({ fold: "1 in" });
  expect(two.questions.join()).not.toContain("full sheets");
  expect(two.changes).toEqual([expect.stringContaining('folded edges 1" on every side, before not given')]);
  expect(JSON.parse(read("my oak", "job.json").toString()).asked).toBe("Oak panels and their cutting files, please.\nThey fold back 1 inch.");
  expect(zipped("my oak", "Cutting files.zip").length).toBe(sizes.length);
  // Without cutting files the old ones, now of another size, are not left lying there.
  const three = await call("run_cut_list_job", { ...args, asked: "No cutting files.", cuts: false });
  expect(three.files).not.toContain("Cutting files.zip");
  expect(existsSync(join(dir, "my oak", "Cutting files.zip"))).toBe(false);
  // The command line goes on with the same folder.
  const cli = run(["job", join(dir, "my oak"), "--cuts"]);
  expect(JSON.parse(cli.stdout.trim().split("\n").at(-1)!)).toMatchObject({ ok: true });
  expect(existsSync(join(dir, "my oak", "Cutting files.zip"))).toBe(true);
});

test("a panel corrected in the drawing is part of the job", async () => {
  const args = { path: "wall.pdf", color: "oak", folder: "corrected", asked: "Oak cut list" };
  const one = await call("run_cut_list_job", args);
  expect(one.files).not.toContain("Drawing.tcad");
  await call("correct_cut_list", { action: "leave_out", panel: "P-3" });
  const two = await call("run_cut_list_job", args);
  expect(two.colors[0].panels).toBeLessThan(one.colors[0].panels);
  // Also when the drawing with the correction is no longer open.
  store().load(newDocument());
  expect((await call("run_cut_list_job", args)).colors[0].panels).toBe(two.colors[0].panels);
});

test("what nobody said is refused, before anything is written", async () => {
  const args = { path: "wall.pdf", color: "oak", folder: "refused", asked: "Oak cut list, 1 inch folds" };
  await expect(call("run_cut_list_job", { ...args, fold: "2 in" })).rejects.toThrow(/does not stand in asked/);
  await expect(call("run_cut_list_job", { ...args, fold: "1" })).rejects.toThrow(/with its unit/);
  await expect(call("run_cut_list_job", { ...args, waste: 10 })).rejects.toThrow(/does not stand in asked/);
  await expect(call("run_cut_list_job", { ...args, sheet: "48 x 96 in" })).rejects.toThrow(/does not stand in asked/);
  await expect(call("run_cut_list_job", { ...args, asked: "" })).rejects.toThrow(/word for word/);
  await expect(call("run_cut_list_job", { ...args, color: "panel color" })).rejects.toThrow(/fits 2 colors/);
  await expect(call("run_cut_list_job", { ...args, color: "all", cuts: true })).rejects.toThrow(/one color/);
  await expect(call("run_cut_list_job", { ...args, folder: "../out" })).rejects.toThrow();
  expect(existsSync(join(dir, "refused"))).toBe(false);
  mkdirSync(join(dir, "photos"));
  writeFileSync(join(dir, "photos", "a.txt"), "mine");
  await expect(call("run_cut_list_job", { ...args, folder: "photos" })).rejects.toThrow(/other files in it/);
  expect(readdirSync(join(dir, "photos"))).toEqual(["a.txt"]);
});

test("a hole job in one call, and again after an answer", async () => {
  const args = { path: "holes.pdf", panels: ["K-9 to K-14"] };
  const one = await call("run_hole_job", { ...args, asked: "Add the holes to K-9 to K-14 please" });
  expect(one).toMatchObject({ folder: "holes holes", rules: { holes: ["K-9 to K-14"] } });
  expect(one.status).toStartWith("NOT CHECKED");
  expect(one.panels).toHaveLength(4);
  expect(one.stayWithoutHoles).toEqual(expect.arrayContaining(["K-13", "K-14"]));
  expect(one.tellUser).toContain("engineer");
  expect(zipped("holes holes", "Cutting files.zip").filter(([n]) => n.endsWith(".dxf"))).toHaveLength(4);
  // A drawing that somebody changed is not lost.
  appendFileSync(join(dir, "holes holes", "Drawing.tcad"), " ");
  await expect(call("run_hole_job", { ...args, asked: "Top is 3 inches", top: "4 in" })).rejects.toThrow(/does not stand in asked/);
  await expect(call("run_hole_job", { ...args, asked: "Top is 3 inches", top: "3" })).rejects.toThrow(/with its unit/);
  const two = await call("run_hole_job", { ...args, asked: "Top is 3 inches", top: "3 in" });
  expect(two.changes.length).toBeGreaterThan(0);
  expect(two.panels[0]).toContain('3" down');
  expect(existsSync(join(dir, "holes holes", "Drawing changed by hand.tcad"))).toBe(true);
  // Edges stored as a string[] (as HoleJobDialog and carryJob write them) must be kept when another edge is added.
  const jobPath = join(dir, "holes holes", "job.json");
  const saved = JSON.parse(readFileSync(jobPath, "utf8"));
  saved.edges = ["top=3in"];
  writeFileSync(jobPath, JSON.stringify(saved, null, 1));
  const three = await call("run_hole_job", { ...args, asked: "Bottom is 4 inches", bottom: "4 in" });
  expect(three.panels[0]).toContain('3" + 18" + 4" down');
  // A sheet without a scale: the tool that takes one is named.
  const bare = new Sheet(48).rect(0, 0, 60, 80).text([30, 50], "M-1").rect(61, 0, 40, 80).text([81, 50], "M-2").line([0, -10], [90, -10]).line([0, -20], [90, -20]).line([0, -30], [90, -30]);
  for (const x of [2, 30, 58]) for (const y of [2.5, 77.5]) bare.dot([x, y]);
  writeFileSync(join(dir, "bare.pdf"), pdfOf(bare));
  await expect(call("run_hole_job", { path: "bare.pdf", panels: ["all"], asked: "Holes please" })).rejects.toThrow(/read_panels/);
  await expect(call("run_cut_list_job", { path: "holes.pdf", color: "oak", asked: "oak", folder: "holes holes" })).rejects.toThrow(/adds holes/);
});

test("a drawing with unsaved work stays open, and the answer says where the new one is", async () => {
  await call("add_shapes", { shapes: [{ kind: "rect", name: "mine", from: { x: 0, y: 0 }, to: { x: 200, y: 100 } }] });
  const { doc } = store();
  const r = await call("run_hole_job", { path: "holes.pdf", panels: ["K-9"], asked: "Holes for K-9", folder: "beside" });
  expect(r.openNow).toBeUndefined();
  expect(r.notOpened).toContain("beside/Drawing.tcad");
  expect(store().doc).toBe(doc);
  expect(existsSync(join(dir, "beside", "Drawing.tcad"))).toBe(true);
});

test("the rules lead to the job tools", () => {
  expect(writingRulesFor("make a cut list from walls.pdf")).toContain("run_cut_list_job");
  expect(writingRulesFor("add holes to the panels in sheet.pdf")).toContain("run_hole_job");
  expect(writingRulesFor("a changed PDF for the panel job")).toContain("carry_job");
  expect(writingRulesFor("draw a kitchen")).not.toContain("run_cut_list_job");
});

test("recut_panels makes files for damaged panels only, in a folder of their own, and only for what the user said", async () => {
  await call("run_cut_list_job", { path: "wall.pdf", color: "oak", folder: "recut job", asked: "Oak cut list with cutting files, 1 inch folds", fold: "1 in", cuts: true });
  const before = readdirSync(join(dir, "recut job")).filter((f) => f !== "job.json").map((f) => [f, read("recut job", f).toString("base64")]);
  const r = await call("recut_panels", { folder: "recut job", asked: "Two of P-1 fell off the truck", panels: [{ panel: "P-1", count: 2 }] });
  expect(r).toMatchObject({ recut: 1, folder: "recut job/Recut 1 - P-1 x 2", panels: [{ panel: "P-1", count: 2, state: "waits, do not cut" }] });
  expect(r.status).toStartWith("NOT TO BE CUT YET");
  expect(r.tellUser).toContain("did not change");
  expect(readdirSync(join(dir, "recut job", "Recut 1 - P-1 x 2")).sort()).toEqual([...r.files].sort());
  for (const [f, was] of before) expect(read("recut job", f).toString("base64")).toBe(was);
  expect(JSON.parse(read("recut job", "job.json").toString()).recuts).toHaveLength(1);
  await expect(call("recut_panels", { folder: "recut job", asked: "P-1 is damaged", panels: [{ panel: "P-2" }] })).rejects.toThrow(/does not stand in asked/);
  await expect(call("recut_panels", { folder: "recut job", asked: "P-1 is damaged", panels: [{ panel: "P-1", count: 3 }] })).rejects.toThrow(/Ask how many/);
  await expect(call("recut_panels", { folder: "nothing", asked: "P-1 is damaged", panels: [{ panel: "P-1" }] })).rejects.toThrow(/no saved job/);
  expect(writingRulesFor("a panel of the job was damaged")).toContain("recut_panels");
});

test("carry_job continues a saved job with a changed PDF", async () => {
  const s1 = cutSheet();
  const s2 = cutSheet();
  s2.board(0, 200, 60, 36, OAK);
  writeFileSync(join(dir, "v1.pdf"), pdfOf(s1));
  writeFileSync(join(dir, "v2.pdf"), pdfOf(s2));
  const first = await call("run_cut_list_job", { path: "v1.pdf", color: "oak", folder: "rev job", asked: "Oak cut list" });
  expect(first.colors[0].panels).toBe(15);
  const next = await call("carry_job", { folder: "rev job", path: "v2.pdf", asked: "Revised sheet added one panel" });
  expect(next.same).toBe(15);
  expect(next.new).toBe(1);
  expect(next.changed).toBe(0);
  expect(next.gone).toBe(0);
  expect(next.files).toEqual(expect.arrayContaining(["What changed.txt", "What changed marked.pdf"]));
  expect(existsSync(join(dir, "rev job", "What changed.txt"))).toBe(true);
  expect(existsSync(join(dir, "rev job", "What changed marked.pdf"))).toBe(true);
  expect(next.tellUser).toContain("What changed.txt");
  expect(next.tellUser).toContain("nobody has checked");

  // Malformed job.json fails with a clear message instead of a raw SyntaxError.
  mkdirSync(join(dir, "bad job"));
  writeFileSync(join(dir, "bad job", "job.json"), "{not json");
  await expect(call("carry_job", { folder: "bad job", path: "v2.pdf" })).rejects.toThrow(/can't be read/);
});

test("compare_versions compares two PDFs and optionally writes a marked PDF", async () => {
  const r = await call("compare_versions", { oldPath: "v1.pdf", newPath: "v2.pdf", out: "diff.pdf" });
  expect(r.same).toBe(false);
  expect(r.changeCount).toBeGreaterThan(0);
  expect(r.changes.length).toBeGreaterThan(0);
  expect(existsSync(join(dir, "diff.pdf"))).toBe(true);
  // The job giver's PDF is never the place for the marked copy.
  const was = readFileSync(join(dir, "v2.pdf"));
  for (const out of ["v2.pdf", "./v2.pdf", "v1.pdf"]) await expect(call("compare_versions", { oldPath: "v1.pdf", newPath: "v2.pdf", out })).rejects.toThrow();
  expect(readFileSync(join(dir, "v2.pdf")).equals(was)).toBe(true);
});

test("run_cut_list_job accepts edge hardware rules and site measurements", async () => {
  const args = { path: "wall.pdf", color: "oak", folder: "hw site job" };
  await expect(call("run_cut_list_job", { ...args, asked: "Oak cut list with profile on all edges", profile: "all", profileLength: "12 ft" })).rejects.toThrow(/does not stand in asked/);
  const one = await call("run_cut_list_job", {
    ...args,
    asked: "Oak cut list with profile on all edges in 12 ft lengths, fasteners on left and right at most 16 in apart and 2 in from corners",
    profile: "all",
    profileLength: "12 ft",
    fasteners: "sides",
    fastenerSpacing: "16 in",
    fastenerEnd: "2 in",
  });
  expect(one.rules).toMatchObject({ profile: "all", profileLength: "12 ft", fasteners: "sides", fastenerSpacing: "16 in", fastenerEnd: "2 in" });
  const two = await call("run_cut_list_job", { ...args, asked: 'S-1 measured 225 1/2", put it in the right panel', measured: 'S-1 = 225 1/2"', take: "S-1 = right" });
  expect(two.changes.join(" ")).toContain("P-");
});

test("a measurement and edges that the user didn't give are refused", async () => {
  const args = { path: "wall.pdf", color: "oak", folder: "not said", asked: "Oak cut list, 1 inch folds" };
  for (const more of [{ measured: 'S-1 = 225 1/2"' }, { take: "S-1 = right" }, { profile: "all" }, { fasteners: "left, right" }]) await expect(call("run_cut_list_job", { ...args, ...more })).rejects.toThrow(/does not stand in asked/);
  expect(existsSync(join(dir, "not said"))).toBe(false);
});

test("the set to send out for approval, with the cover only in the user's words", async () => {
  const args = { path: "holes.pdf", panels: ["all"], asked: "Holes please, and the approval set for Invented Hall", folder: "approval" };
  await expect(call("run_hole_job", { ...args, approvalSet: { company: "Acme" } })).rejects.toThrow(/does not stand in asked/);
  await expect(call("run_hole_job", { ...args, approvalSet: { result: "approved" } })).rejects.toThrow(/result/);
  const r = await call("run_hole_job", { ...args, approvalSet: { job: "Invented Hall" } });
  expect(r.files).toEqual(expect.arrayContaining(["Approval set.pdf", "Approval message.txt"]));
  expect(r.tellUser).toContain("only the user records the approver's answer");
  expect(JSON.parse(read("approval", "job.json").toString()).approval.sets).toHaveLength(1);
  const cut = await call("run_cut_list_job", { path: "wall.pdf", color: "oak", asked: "The oak panels and the approval set", approvalSet: {}, folder: "oak approval" });
  expect(cut.files).toContain("Approval set.pdf");
});

test("sheets count as cut only when the user says so, and says which", async () => {
  const args = { path: "wall.pdf", color: "oak", folder: "uncut", alreadyCut: "1, 2" };
  await expect(call("run_cut_list_job", { ...args, asked: "Cut list for oak sheets 1 and 2" })).rejects.toThrow(/does not stand in asked/);
  await expect(call("run_cut_list_job", { ...args, asked: "Sheet 1 is already cut" })).rejects.toThrow(/does not stand in asked/);
  // Said: the guard lets it through, and the job then finds no such sheet from an earlier run.
  await expect(call("run_cut_list_job", { ...args, asked: "Sheets 1 to 2 are cut" })).rejects.toThrow(/no sheet 1/);
  expect(existsSync(join(dir, "uncut"))).toBe(false);
});
