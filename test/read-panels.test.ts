// Panels and holes read from a page of a PDF. All sheets here are invented.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeCall } from "../bridge/route";
import { forgetAgentFiles } from "../src/agent/fileTools";
import { writingRulesFor } from "../src/agent/instructions";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { run as cli } from "../src/cli/run";
import { type ReadOptions, lengthText, readPanels } from "../src/kernel/readPanels";
import { rememberPdf } from "../src/state/originalPdf";
import { pdfOpener } from "../src/state/pdfFile";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

const dir = mkdtempSync(join(tmpdir(), "tcad-panels-"));
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => {
  pdfOpener.open = open;
  rmSync(dir, { recursive: true });
});

async function read(s: Sheet | string, o: ReadOptions = {}) {
  const file = await openPdfHere(pdfOf(s));
  const { sheet, scales } = await file.sheet(1);
  file.close();
  return readPanels(sheet, { named: scales, ...o });
}
type Got = Awaited<ReturnType<typeof read>>;
const sizes = (r: Got) => Object.fromEntries(r.panels.map((p) => [p.mark ?? "?", `${lengthText(p.width, r.units)} x ${lengthText(p.height, r.units)}, ${p.holes.length}`]));
const doubts = (r: Got, type: string) => r.doubts.filter((d) => d.type === type);

/** Six holes, 2" from the sides and 2 1/2" from top and bottom. */
const holes = (s: Sheet, x: number, y: number, w: number, h: number, middle = "0 0 0") => {
  for (const [i, X] of [x + 2, x + w / 2, x + w - 2].entries()) for (const Y of [y + 2.5, y + h - 2.5]) s.dot([X, Y], 1.2, i === 1 && Y < y + h / 2 ? middle : "0 0 0");
};
const legend = (s: Sheet) => s.dot([300, 60], 3).text([345, 60], '5/16" SLIDING HOLE').dot([300, 45], 3, "0 0 1").text([345, 45], '7/32" FIXED HOLE');
/** Two panels with a joint, dimensions, holes with a fixed one each, and a legend: 40 1/8" and 30 5/16" wide, 60 3/4" high. */
function wall(ends: "arrows" | "slashes" = "arrows", scale = 48, words = `SCALE: 1/4" = 1'-0"`) {
  const s = new Sheet(scale, ends);
  s.rect(0, 0, 40.125, 60.75).rect(40.625, 0, 30.3125, 60.75);
  s.text([20, 34], "K-1").text([56, 34], "K-2");
  holes(s, 0, 0, 40.125, 60.75, "0 0 1");
  holes(s, 40.625, 0, 30.3125, 60.75, "0 0 1");
  s.dim(0, 40.125, 72, `40 1/8"`).dim(40.625, 70.9375, 72, `30 5/16"`).dim(0, 60.75, -14, `5'-0 3/4"`, true).dim(0, 60.75, 85, `60 3/4"`, true);
  legend(s);
  if (words) s.text([200, -40], words);
  return s;
}

describe("reading", () => {
  for (const ends of ["arrows", "slashes"] as const)
    test(`panels, true sizes and two kinds of holes, dimensions with ${ends}`, async () => {
      const r = await read(wall(ends));
      expect(r.scale).toBe(48);
      expect(sizes(r)).toEqual({ "K-1": `40 1/8" x 60 3/4", 6`, "K-2": `30 5/16" x 60 3/4", 6` });
      expect(r.panels.every((p) => p.written.every(Boolean))).toBe(true);
      expect(r.kinds.map((k) => [k.color, k.count, lengthText(k.size!, "in"), k.from, !!k.fixed])).toEqual([["black", 10, `5/16"`, "legend", false], ["blue", 2, `7/32"`, "legend", true]]);
      // The legend's own dots are no holes, and nothing is missing.
      expect(r.doubts.filter((d) => !["not-measured", "hole-size"].includes(d.type))).toEqual([]);
    });

  test("a black dot with a thick blue line around it is a blue one", async () => {
    const s = wall();
    s.rect(80, 0, 40, 60.75).text([95, 34], "K-3");
    holes(s, 80, 0, 40, 60.75);
    s.dot([100, 2.5], 1.2, "0 0 1", true);
    s.ops.push(s.ops.pop()!.replace(" 0.3 w ", " 1 w "));
    const r = await read(s);
    expect(r.panels.map((p) => p.holes.filter((h) => r.kinds[h.kind].fixed).length)).toEqual([1, 1, 1]);
    expect(r.panels.map((p) => p.holes.length)).toEqual([6, 6, 6]);
  });

  test("printed smaller than it says: the dimensions give the scale, and it is told", async () => {
    const r = await read(wall("arrows", 60));
    expect(r.scale).toBeCloseTo(60, 0);
    expect(sizes(r)["K-1"]).toBe(`40 1/8" x 60 3/4", 6`);
    expect(doubts(r, "scale")[0].text).toContain("1:48");
  });

  test("no scale and no dimensions: it asks instead of guessing", async () => {
    const s = new Sheet().rect(0, 0, 40, 60).text([20, 30], "K-1").rect(41, 0, 40, 60).text([60, 30], "K-2").line([0, -9], [90, -9]).line([0, -12], [90, -12]).line([0, -15], [90, -15]);
    await expect(read(s)).rejects.toThrow(/scale/i);
    const r = await read(s, { scale: 48 });
    expect(sizes(r)).toEqual({ "K-1": `40" x 60", 0`, "K-2": `40" x 60", 0` });
    expect(doubts(r, "not-measured")[0].panels.sort()).toEqual(["K-1", "K-2"]);
  });

  test("a written size that the lines contradict is told", async () => {
    const s = wall();
    s.rect(80, 0, 30, 60.75).text([95, 34], "K-3").dim(80, 110, 72, `36"`);
    const r = await read(s);
    const k3 = r.panels.find((p) => p.mark === "K-3")!;
    expect(k3.drawn.width / 25.4).toBeCloseTo(30, 1);
    expect(r.doubts.some((d) => d.panels.includes("K-3") && /36/.test(d.text))).toBe(true);
  });

  test("single lines, a notch, one number on two panels, a number without an outline", async () => {
    const s = wall();
    // Below: a grid of single lines.
    s.line([0, -30], [90, -30]).line([0, -80], [90, -80]).line([0, -80], [0, -30]).line([44, -80], [44, -30]).line([90, -80], [90, -30]);
    s.text([22, -55], "K-4").text([67, -55], "K-5");
    s.poly([[120, 0], [170, 0], [170, 60], [150, 60], [150, 40], [120, 40]]).text([155, 20], "K-6");
    s.rect(180, 0, 30, 20).text([195, 10], "K-7").rect(180, 30, 30, 25).text([195, 42], "K-7");
    s.text([240, 100], "K-9");
    const r = await read(s);
    expect(sizes(r)).toMatchObject({ "K-4": `44" x 50", 0`, "K-5": `46" x 50", 0`, "K-6": `50" x 60", 0` });
    expect(r.panels.find((p) => p.mark === "K-6")!.ring.length).toBe(6);
    expect(r.panels.filter((p) => p.traced).map((p) => p.mark).sort()).toEqual(["K-4", "K-5"]);
    expect(r.panels.filter((p) => p.mark === "K-7").length).toBe(2);
    expect(doubts(r, "same-number")[0].panels).toContain("K-7");
    expect(doubts(r, "no-outline")[0].panels).toEqual(["K-9"]);
  });

  test("holes whose size nobody wrote are taken as drawn, or stay without a size", async () => {
    const make = (r: number) => {
      const s = new Sheet(12).rect(0, 0, 40, 30).text([20, 20], "K-1").rect(41, 0, 40, 30).text([60, 20], "K-2").text([20, -10], `SCALE: 1" = 1'-0"`);
      for (const x of [2, 20, 38, 43, 61, 79]) s.dot([x, 2.5], r, "0 0 0", true);
      return s;
    };
    const small = await read(make(0.9375)); // 5/16" at 1:12
    expect(small.kinds[0]).toMatchObject({ color: "open", from: "drawn" });
    expect(lengthText(small.kinds[0].size!, "in")).toBe(`5/16"`);
    expect(doubts(small, "hole-size").length).toBe(1);
    const large = await read(make(4.4));
    expect(large.kinds[0].size).toBeNull();
    expect(doubts(large, "hole-size").length).toBe(1);
    expect((await read(make(4.4), { holes: { all: 8 } })).kinds[0]).toMatchObject({ size: 8, from: "given" });
  });

  test("millimetres and plain numbers", async () => {
    const mm = 1 / 25.4;
    const s = new Sheet(50);
    s.rect(0, 0, 1200 * mm, 2400 * mm).rect(1208 * mm, 0, 1000 * mm, 2400 * mm);
    s.text([600 * mm, 1000 * mm], "1").text([1700 * mm, 1000 * mm], "2").text([50, -30], "SCALE 1:50");
    s.dim(0, 1200 * mm, 105, "1200").dim(1208 * mm, 2208 * mm, 105, "1000").dim(0, 2400 * mm, -14, "2400", true);
    for (const x of [30, 600, 1170, 1238, 1700, 2178]) s.dot([x * mm, 40 * mm], 1);
    const r = await read(s);
    expect(r.units).toBe("mm");
    expect(sizes(r)).toEqual({ "1": "1200 mm x 2400 mm, 3", "2": "1000 mm x 2400 mm, 3" });
  });

  test("a scan says that it is one", async () => {
    await expect(read("q 1728 0 0 1296 0 0 cm /Im Do Q")).rejects.toThrow(/scan or a photo/);
  });
});

const file = (name: string, ...pages: (Sheet | string)[]) => {
  writeFileSync(join(dir, name), pdfOf(...pages));
  return join(dir, name);
};
const tcad = (...args: string[]) => {
  const r = cli(args);
  return { code: r.code, ...JSON.parse(r.stdout) };
};

test("tcad: reads, refuses to read twice, copies holes, and saves only what is new onto the PDF", () => {
  const pdf = file("wall.pdf", wall());
  const d = join(dir, "wall.tcad");
  tcad("new", d);
  const r = tcad("panels.read", d, "--pdf", pdf);
  expect(r.data).toMatchObject({ created: 14, scale: 48 });
  expect(r.data.panels.map((p: any) => [p.panel, p.size, p.holes])).toEqual(expect.arrayContaining([["K-1", `40 1/8" x 60 3/4"`, 6], ["K-2", `30 5/16" x 60 3/4"`, 6]]));
  expect(tcad("panels.read", d).error.message).toContain("in the drawing already");
  expect(tcad("panels.read", d, "--replace", "true").data).toMatchObject({ removed: r.changed.added, created: 14 });
  expect(tcad("holes.check", d).data).toMatchObject({ panels: 2, holes: 12, fixed: 2 });
  tcad("draw.circle", d, "--center", "100,100", "--r", "4");
  const out = tcad("underlay.export", d, "--out", join(dir, "copy.pdf"));
  expect(out.ok).toBe(true);
  expect(JSON.stringify(out)).toMatch(/read from/);
});

test("tcad: which page, one panel only, wrong names and files", () => {
  const two = file("two.pdf", wall(), wall("slashes"));
  const d = join(dir, "two.tcad");
  tcad("new", d);
  expect(tcad("panels.read", d, "--pdf", two).error.message).toContain("2 pages");
  expect(tcad("panels.read", d, "--pdf", two, "--page", "3").error.message).toContain("only 2 pages");
  expect(tcad("panels.read", d, "--pdf", join(dir, "none.pdf")).error.message).toContain("There is no file");
  expect(tcad("panels.read", d).ok).toBe(false);
  expect(tcad("panels.read", d, "--pdf", two, "--page", "2", "--only", '["X-1"]').error.message).toContain("K-1");
  expect(tcad("panels.read", d, "--pdf", two, "--page", "2", "--only", '["K-2"]').data.panels.map((p: any) => p.panel)).toEqual(["K-2"]);
});

test("a drawing that TemariCad itself saved as a PDF is read back", () => {
  const d = join(dir, "own.tcad");
  tcad("new", d);
  const I = 25.4;
  for (const [i, x] of [0, 50].entries()) {
    tcad("draw.rect", d, "--from", `${x * I},0`, "--to", `${(x + 48.5) * I},${30.25 * I}`);
    tcad("draw.text", d, "--text", `B-${i + 1}`, "--at", `${(x + 20) * I},${15 * I}`, "--height", "2.5");
    for (const h of [2, 46.5]) tcad("draw.circle", d, "--center", `${(x + h) * I},${2 * I}`, "--r", "3.96875");
  }
  const pdf = join(dir, "own.pdf");
  tcad("export.pdf", d, "--scale", "24", "--out", pdf);
  const back = join(dir, "back.tcad");
  tcad("new", back);
  const r = tcad("panels.read", back, "--pdf", pdf, "--printed", "24");
  expect(r.data.panels.map((p: any) => [p.panel, p.size, p.holes]).sort()).toEqual([["B-1", `48 1/2" x 30 1/4"`, 2], ["B-2", `48 1/2" x 30 1/4"`, 2]]);
});

describe("the local AI's tool", () => {
  const store = () => useDocumentStore.getState();
  let asked: string[] = [];
  let answer = true;
  const host: AgentHost = { confirm: async (m) => (asked.push(m), answer), zoomFit: () => {}, renderPng: async () => ({ png: new Uint8Array(), bbox: null }) };
  const wire = (v: unknown) => JSON.parse(JSON.stringify(v));
  const call = async (args: object, h = host) => JSON.parse((await routeCall({ call: async (n, a) => wire(await runAgentTool(n, wire(a), h)) }, dir, "read_panels", args)).text);
  beforeEach(() => {
    store().load(newDocument());
    forgetAgentFiles();
    rememberPdf(null);
    [asked, answer] = [[], true];
  });

  test("reads a PDF of the agent folder in one undo step, then the one behind the drawing", async () => {
    file("agent.pdf", wall());
    const r = await call({ path: "agent.pdf" });
    expect(r).toMatchObject({ read: { panels: 2, holes: 12 }, scale: 48 });
    expect(r.panels).toContain(`K-1: 40 1/8" x 60 3/4", 6 holes`);
    expect(store().doc.underlay?.pdf).toMatchObject({ name: "agent.pdf", page: 1 });
    expect(store().undoStack.length).toBe(1);
    await expect(call({})).rejects.toThrow(/already/);
    // Its own objects: nobody is asked.
    expect(await call({ replace: true })).toMatchObject({ read: { panels: 2 } });
    expect(asked).toEqual([]);
    store().undo();
    store().undo();
    expect(store().doc.entities.length).toBe(0);
  });

  test("asks before it replaces what the user had read, and keeps a copy when nobody is there", async () => {
    file("agent.pdf", wall());
    await call({ path: "agent.pdf" });
    store().load({ ...store().doc });
    answer = false;
    await expect(call({ replace: true })).rejects.toThrow();
    expect(asked[0]).toContain("16 objects");
    store().load({ ...store().doc }, { dirty: true });
    const r = await call({ path: "agent.pdf", replace: true }, { ...host, unattended: true });
    expect(r.__keep).toBeUndefined();
    expect(r.copyKept).toBeTruthy();
  });

  test("says what is wrong", async () => {
    await expect(call({})).rejects.toThrow(/no PDF behind/);
    file("two.pdf", wall(), wall());
    await expect(call({ path: "two.pdf" })).rejects.toThrow(/2 pages/);
    await expect(call({ path: "two.pdf", page: 5 })).rejects.toThrow(/only 2 pages/);
    file("scan.pdf", "q 1728 0 0 1296 0 0 cm /Im Do Q");
    await expect(call({ path: "scan.pdf" })).rejects.toThrow(/scan/);
    writeFileSync(join(dir, "text.pdf"), "hello");
    await expect(call({ path: "text.pdf" })).rejects.toThrow(/not a PDF/);
    await expect(call({ path: "../x.pdf" })).rejects.toThrow();
    expect(store().doc.entities.length).toBe(0);
    expect(store().doc.underlay).toBeUndefined();
  });

  test("a long sheet is told in short", async () => {
    const s = new Sheet(96);
    for (let i = 0; i < 100; i++) s.rect((i % 10) * 41, Math.floor(i / 10) * 21, 40, 20).text([(i % 10) * 41 + 20, Math.floor(i / 10) * 21 + 10], `Q-${i + 1}`, 6);
    file("long.pdf", s);
    const r = await call({ path: "long.pdf", printed: 96 });
    expect(r.read.panels).toBe(100);
    expect(r.panels).toMatchObject({ more: 40 });
    expect(JSON.stringify(r).length).toBeLessThan(6000);
  });

  test("the instructions name it when the task is about panels", () => {
    expect(writingRulesFor("read the panels from the pdf")).toContain("read_panels");
    expect(writingRulesFor("draw a kitchen")).not.toContain("read_panels");
  });
});

test("the command wants a page that is whole", () => {
  const s = new Session(newDocument());
  for (const sheet of [{}, { width: 10, height: 10, pictured: 0, shapes: [{ pts: [{ x: NaN, y: 0 }, { x: 1, y: 1 }], fill: null, stroke: null }], dots: [], texts: [] }]) expect(execute(s, "panels.read", { sheet })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  expect(execute(s, "panels.read", {}).ok).toBe(false);
});

test("a width for a color that no hole has is refused, not dropped", () => {
  const d = join(dir, "colors.tcad");
  tcad("new", d);
  const pdf = file("colors.pdf", wall());
  expect(tcad("panels.read", d, "--pdf", pdf, "--holes", '{"red":"8 mm"}').error.message).toContain("black and blue");
  expect(tcad("panels.read", d, "--pdf", pdf, "--holes", '{"blue":"6 mm"}').data.holes).toMatchObject([{ dots: "black", size: '5/16"' }, { dots: "blue", from: "given" }]);
});
