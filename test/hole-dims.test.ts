// Dimensions from the edges of panels to their holes: draw.holeDims, and a whole job from a PDF sheet to a copy of it.
// All panels and sheets here are invented.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { run as cli } from "../src/cli/run";
import { dimGeometry, dimStyleOf, textBox } from "../src/kernel/dimensions";
import { holeChains } from "../src/kernel/holeDims";
import { textCorners } from "../src/kernel/prims";
import type { CircleEntity, DimensionEntity, TextEntity } from "../src/kernel/types";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

const dir = mkdtempSync(join(tmpdir(), "tcad-hole-dims-"));
afterAll(() => rmSync(dir, { recursive: true }));

const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const start = (units = "mm") => {
  const s = new Session({ ...newDocument(), units } as any);
  run(s, "layer.add", { id: "w", name: "Wall", scale: 25 });
  return s;
};
function panel(s: Session, mark: string, [x, y, w, h]: number[], xs: number[], ys: number[], points?: number[][]) {
  run(s, "draw.polyline", { id: mark, layer: "w", closed: true, points: (points ?? [[0, 0], [w, 0], [w, h], [0, h]]).map(([a, b]) => [x + a, y + b]) });
  run(s, "draw.text", { layer: "w", text: mark, at: [x + w / 2, y + h * 0.4], height: 3, align: "center" });
  for (const b of ys) for (const a of xs) run(s, "draw.circle", { layer: "w", center: [x + a, y + b], r: 5 });
}
const dims = (s: { doc: { entities: any[] } }) => s.doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension");
const words = (s: Session, d: DimensionEntity) => dimGeometry(d, s.doc.layers.find((l) => l.id === d.layerId)!.scale, dimStyleOf(s.doc), s.doc.units).text!;
/** The strings as texts, each from left to right or from the bottom up. */
function strings(s: Session, type: "horizontal" | "vertical") {
  const by = new Map<string, DimensionEntity[]>();
  for (const d of dims(s)) if (d.dimType === type) by.set(d.groupId!, [...(by.get(d.groupId!) ?? []), d]);
  const k = type === "horizontal" ? "x" : "y";
  return [...by.values()].map((ds) => ds.sort((a, b) => a.points[0][k] - b.points[0][k]).map((d) => words(s, d).str).join(" + ")).sort();
}
const box = (ps: { x: number; y: number }[]) => [Math.min(...ps.map((p) => p.x)), Math.min(...ps.map((p) => p.y)), Math.max(...ps.map((p) => p.x)), Math.max(...ps.map((p) => p.y))];
const meet = (a: number[], b: number[]) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
/** Numbers that lie on another number, on a hole or on a text. */
function clashes(s: Session) {
  const all = dims(s).map((d) => ({ str: words(s, d).str, b: box(textBox(words(s, d))) }));
  const others = s.doc.entities.flatMap((e) => (e.kind === "circle" ? [{ str: "hole", b: [e.center.x - e.r, e.center.y - e.r, e.center.x + e.r, e.center.y + e.r] }] : e.kind === "text" ? [{ str: (e as TextEntity).text, b: box(textCorners(e as TextEntity, s.index.ctx)) }] : []));
  return all.flatMap((a, i) => [...all.slice(i + 1), ...others].filter((b) => meet(a.b, b.b)).map((b) => `${a.str} on ${b.str}`));
}

/** Numbers that lie on another number or on a hole, by their own slanted outlines. */
function slantedClashes(s: Session) {
  const all = dims(s).map((d) => ({ str: words(s, d).str, p: textBox(words(s, d)) }));
  const holes = s.doc.entities.flatMap((e) => (e.kind === "circle" ? [{ str: "hole", p: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: e.center.x + x * e.r, y: e.center.y + y * e.r })) }] : []));
  // Two convex shapes are apart when an edge of one of them parts them.
  const apart = (a: { x: number; y: number }[], b: { x: number; y: number }[]) =>
    [a, b].some((r) => r.some((p, i) => {
      const q = r[(i + 1) % r.length];
      const side = (v: { x: number; y: number }) => (q.x - p.x) * v.y - (q.y - p.y) * v.x;
      const [u, v] = [a.map(side), b.map(side)];
      return Math.max(...u) <= Math.min(...v) || Math.max(...v) <= Math.min(...u);
    }));
  return all.flatMap((a, i) => [...all.slice(i + 1), ...holes].filter((b) => !apart(a.p, b.p)).map((b) => `${a.str} on ${b.str}`));
}

describe("what is measured", () => {
  const square = [[{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 800 }, { x: 0, y: 800 }]];
  const grid = (xs: number[], ys: number[]) => ys.flatMap((y) => xs.map((x) => ({ x, y })));

  test("equal rows once, also when one has a hole less", () => {
    const holes = grid([50, 500, 950], [60, 740]).concat(grid([50, 950], [400]));
    expect(holeChains(square, holes, "x")).toEqual([{ at: [0, 50, 500, 950, 1000], rows: expect.any(Array) }]);
    expect(holeChains(square, holes, "x")[0].rows.sort((a, b) => a - b)).toEqual([60, 400, 740]);
  });
  test("a row that is moved over gets its own", () => {
    expect(holeChains(square, [...grid([50, 950], [60]), ...grid([80, 950], [740])], "x").map((c) => c.at)).toEqual([[0, 50, 950, 1000], [0, 80, 950, 1000]]);
  });
  test("a notch and a slope: to the edge where the hole is", () => {
    const notched = [[{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 500 }, { x: 1000, y: 500 }, { x: 1000, y: 800 }, { x: 0, y: 800 }]];
    expect(holeChains(notched, [...grid([50, 950], [740]), ...grid([50, 250], [60])], "x").map((c) => c.at).sort((a, b) => a.length - b.length || a.at(-1)! - b.at(-1)!)).toEqual([[0, 50, 250, 300], [0, 50, 950, 1000]]);
    expect(holeChains(notched, [{ x: 950, y: 740 }], "y")[0].at).toEqual([500, 740, 800]);
    const gable = [[{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }]];
    expect(holeChains(gable, [{ x: 900, y: 500 }], "x")[0].at).toEqual([500, 900, 1000]);
  });
});

describe("draw.holeDims", () => {
  test("a wall of panels: every size once, adding up, and no number on another or on a hole", () => {
    const s = start();
    const [xs, ys] = [[50, 750, 1450], [60, 700, 1340]];
    panel(s, "M-1", [0, 0, 1500, 1400], xs, ys);
    panel(s, "M-2", [1510, 0, 900, 1400], [50, 450, 850], ys);
    panel(s, "M-3", [0, 1410, 1500, 700], xs, [60, 640]);
    panel(s, "M-4", [1510, 1410, 900, 700], [50, 450, 850], [60, 640]);
    const r = run(s, "draw.holeDims", { whole: false });
    expect(r).toMatchObject({ name: "hole dimensions", layer: "Hole dimensions", strings: 4, notes: [] });
    expect(r.panels.sort()).toEqual(["M-1", "M-2", "M-3", "M-4"]);
    expect(strings(s, "horizontal")).toEqual(["50 + 400 + 400 + 50", "50 + 700 + 700 + 50"]);
    expect(strings(s, "vertical")).toEqual(["60 + 580 + 60", "60 + 640 + 640 + 60"]);
    expect(clashes(s)).toEqual([]);
    // They have a layer of their own, in the scale of the panels, and are one step to undo.
    expect(s.doc.layers.find((l) => l.name === "Hole dimensions")!.scale).toBe(25);
    s.undo();
    expect(dims(s)).toEqual([]);
    expect(s.doc.layers.some((l) => l.name === "Hole dimensions")).toBe(false);
  });

  test("each panel its own, with its whole size", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], [50, 750, 1450], [60, 700, 1340]);
    panel(s, "M-2", [0, 1410, 1500, 1400], [50, 750, 1450], [60, 700, 1340]);
    const r = run(s, "draw.holeDims", { each: true });
    expect(r.strings).toBe(8);
    expect(strings(s, "horizontal")).toEqual(["1500", "1500", "50 + 700 + 700 + 50", "50 + 700 + 700 + 50"]);
    expect(clashes(s)).toEqual([]);
    run(s, "draw.holeDims");
    expect(strings(s, "horizontal")).toEqual(["1500", "50 + 700 + 700 + 50"]);
  });

  test("inches: fractions, three decimals where there is none, never feet", () => {
    const s = start("architectural");
    const i = 25.4;
    panel(s, "M-1", [0, 0, 89.375 * i, 26.8125 * i], [2, 2 + 85.375 / 3, 2 + (2 * 85.375) / 3, 87.375].map((v) => v * i), [2.5, 24.3125].map((v) => v * i));
    run(s, "draw.holeDims");
    expect(strings(s, "horizontal")).toEqual([`2" + 28.458" + 28.458" + 28.458" + 2"`, `89 3/8"`]);
    expect(strings(s, "vertical")).toEqual([`2 1/2" + 21 13/16" + 2 1/2"`, `26 13/16"`]);
    expect(clashes(s)).toEqual([]);
  });

  test("they follow a hole that moves, and a second call replaces them and nothing else", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], [50, 750, 1450], [60, 1340]);
    run(s, "draw.dim", { layer: "w", type: "horizontal", from: [0, 0], to: [1500, 0], at: [0, -900] });
    const first = run(s, "draw.holeDims");
    // The whole width stands there already.
    expect(first.alreadyThere).toBe(1);
    const ids = s.doc.entities.filter((e): e is CircleEntity => e.kind === "circle" && e.center.x === 750).map((e) => e.id);
    run(s, "move", { ids, by: [-50, 0] });
    expect(strings(s, "horizontal")).toContain("50 + 650 + 750 + 50");
    const again = run(s, "draw.holeDims");
    expect(again.replaced).toBe(first.created.length);
    expect(dims(s)).toHaveLength(first.created.length + 1);
  });

  test("says what it can't do", () => {
    const s = start();
    expect(() => run(s, "draw.holeDims")).toThrow(/No panel with holes/);
    panel(s, "M-1", [0, 0, 1500, 1400], [], []);
    expect(() => run(s, "draw.holeDims", { panels: ["M-1"] })).toThrow(/No holes on M-1/);
    expect(() => run(s, "draw.holeDims", { panels: ["M-7"] })).toThrow(/No panel for "M-7"/);
  });
});

test("a whole job: read the sheet, copy holes, dimension them, and put them on a copy of the PDF", async () => {
  const sheet = new Sheet();
  // Two drilled panels above, two without holes below them, and words where dimensions would like to go.
  sheet.rect(0, 40.5, 64, 60).rect(64.5, 40.5, 50, 60).rect(0, 10, 64, 30).rect(64.5, 10, 50, 30);
  sheet.text([20, 80], "K-1").text([80, 80], "K-2").text([20, 25], "K-3").text([80, 25], "K-4");
  for (const [x, w] of [[0, 64], [64.5, 50]]) for (const [i, a] of [2, w / 2, w - 2].entries()) for (const b of [43, 70.5, 98]) sheet.dot([x + a, b], 1.2, i === 1 && b === 70.5 ? "0 0 1" : "0 0 0");
  sheet.dim(0, 64, 112, `64"`).dim(64.5, 114.5, 112, `50"`).dim(10, 40, -14, `30"`, true).dim(40.5, 100.5, -14, `60"`, true).dim(10, 40, 126, `30"`, true).dim(40.5, 100.5, 126, `60"`, true);
  sheet.text([32, -12], "SEALANT BY OTHERS").text([90, -20], "SEE DETAIL 4");
  sheet.dot([300, 60], 3).text([345, 60], '5/16" SLIDING HOLE').dot([300, 45], 3, "0 0 1").text([345, 45], '7/32" FIXED HOLE').text([200, -40], `SCALE: 1/4" = 1'-0"`);
  const [pdf, file, out] = ["sheet.pdf", "job.tcad", "copy.pdf"].map((n) => join(dir, n));
  writeFileSync(pdf, pdfOf(sheet));
  const tcad = (...args: string[]) => {
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli/main.ts"), ...args]);
    const e = JSON.parse(r.stdout.toString());
    if (!e.ok) throw new Error(e.error.message);
    return e.data;
  };
  expect(cli(["new", file, "--units", "architectural"]).code).toBe(0);
  expect(tcad("panels.read", file, "--pdf", pdf).panels).toHaveLength(4);
  expect(tcad("holes.copy", file, "--from", '["K-1","K-2"]', "--to", '["K-3","K-4"]').created).toBe(12);
  const d = tcad("draw.holeDims", file);
  // Only the new holes: the sheet shows the others.
  expect(d.panels.sort()).toEqual(["K-3", "K-4"]);
  expect(d.notes).toEqual([]);
  expect(tcad("holes.check", file).problems).toEqual([]);
  const saved = tcad("underlay.export", file, "--out", out);
  expect(saved.notes.join(" ")).toContain("The 12 new holes are marked with dots");

  const read = async (bytes: Uint8Array) => {
    const p = await openPdfHere(bytes);
    const { sheet: page } = await p.sheet(1);
    p.close();
    return page;
  };
  const [before, after] = [await read(pdfOf(sheet)), await read(new Uint8Array(readFileSync(out)))];
  const texts = after.texts.slice(before.texts.length).map((t) => ({ ...t, text: t.text.trim() }));
  expect(texts.map((t) => t.text).filter((t) => t === `30"`)).toHaveLength(2);
  expect(texts.map((t) => t.text).filter((t) => t === `23"`)).toHaveLength(2);
  expect(texts.map((t) => t.text)).toContain(`25"`);
  // No new number on words that the sheet had, or on each other.
  const b = (t: (typeof texts)[number]) => {
    const [w, h] = Math.abs(Math.sin(t.angle)) > 0.5 ? [t.h, t.w] : [t.w, t.h];
    return [t.c.x - w * 0.45, t.c.y - h * 0.35, t.c.x + w * 0.45, t.c.y + h * 0.35];
  };
  expect(texts.flatMap((t, i) => [...before.texts, ...texts.slice(i + 1)].filter((o) => meet(b(t), b(o))).map((o) => `${t.text} on ${o.text}`))).toEqual([]);
});

describe("panels at an angle", () => {
  /** A board turned by `deg`. `plumb`: its bottom and top run at that angle and its ends stay upright, as on a raked wall. */
  function turned(deg: number, plumb = false) {
    const s = start();
    const [c, si] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const at = (x: number, y: number) => (plumb ? [1000 + c * x, 1000 + si * x + y / c] : [1000 + c * x - si * y, 1000 + si * x + c * y]);
    run(s, "draw.polyline", { id: "p", layer: "w", closed: true, points: [at(0, 0), at(1500, 0), at(1500, 900), at(0, 900)] });
    for (const y of [60, 450, 840]) for (const x of [50, 750, 1450]) run(s, "draw.circle", { layer: "w", center: at(x, y), r: 5 });
    return s;
  }
  const sizes = (s: Session) => dims(s).map((d) => words(s, d).str).sort();
  const expected = ["1500", "390", "390", "50", "50", "60", "60", "700", "700", "900"];

  for (const [deg, plumb] of [[20, false], [-30, false], [20, true], [-30, true]] as const)
    test(`${deg} degrees${plumb ? " with plumb ends" : ""}: along the lower sloped edge and square to it`, () => {
      const s = turned(deg, plumb);
      expect(run(s, "draw.holeDims").notes).toEqual([]);
      expect(sizes(s)).toEqual(expected);
      expect(dims(s).every((d) => d.dimType === "aligned" && !!d.slant)).toBe(true);
      // Every dimension line runs along the slope or square to it.
      for (const d of dims(s)) {
        const [a, b] = d.slant!;
        const off = ((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI - deg + 360) % 90;
        expect(Math.min(off, 90 - off)).toBeLessThan(0.01);
      }
      expect(slantedClashes(s)).toEqual([]);
      // Again replaces them.
      expect(run(s, "draw.holeDims").replaced).toBe(10);
      expect(sizes(s)).toEqual(expected);
    });

  test("a hole that is moved takes its sizes along", () => {
    const s = turned(20);
    run(s, "draw.holeDims");
    const holes = s.doc.entities.filter((e) => e.kind === "circle").map((e) => e.id);
    run(s, "move", { ids: ["p", ...holes], by: [100, 50] });
    expect(sizes(s)).toEqual(expected);
  });
});

describe("the agent", () => {
  const agent = (name: string, args: object = {}) => runAgentTool(name, args, { unattended: false, confirm: async () => true, zoomFit() {} } as any) as Promise<any>;
  beforeEach(() => useDocumentStore.getState().load(openDoc()));
  test("dimension_holes needs no numbers and is one undo step", async () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], [50, 750, 1450], [60, 700, 1340]);
    useDocumentStore.getState().load(s.doc);
    const depth = useDocumentStore.getState().undoStack.length;
    const r = await agent("dimension_holes");
    expect(r).toMatchObject({ added: 10, panels: ["M-1"] });
    expect(useDocumentStore.getState().undoStack.length).toBe(depth + 1);
    await expect(agent("dimension_holes", { panels: ["M-9"] })).rejects.toThrow(/No panel/);
  });
});
