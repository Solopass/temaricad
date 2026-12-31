// Feet of edge, edge profile and fasteners of a cut list. Nothing is counted that nobody gave. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { type CutHardware, readCutFixes } from "../src/kernel/cutFixes";
import { cornerPieces, edgesOf, placesOn, sticksFor } from "../src/kernel/edgeParts";
import { hardwareArg } from "../src/api/commands/cutList";
import { runListJob } from "../src/state/jobFile";
import { rulesToFixes } from "../src/state/savedJob";
import { readCutPage } from "../src/state/cutList";
import { edgeCount } from "../src/state/edgeParts";
import { type PanelJob, panelJob, wordingOf } from "../src/state/panelJob";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const IN = 25.4;
const bytes = pdfOf(cutSheet());
const page = await readCutPage(await openPdfHere(bytes.slice()), 1);
const jobOf = async (hardware?: CutHardware, more: Partial<PanelJob> = {}) => (await panelJob([page], bytes, { pdf: "wall.pdf", colors: [{ color: "oak" }], ...(hardware ? { hardware } : {}), ...more }))!;
// 12 whole panels 48 x 24, one of them with a notch of 10 x 8 in its corner, and 3 of 30 x 24. A notch leaves the way around as long.
const EDGE = (12 * 144 + 3 * 108) * IN;
const all = ["left", "right", "top", "bottom"] as const;

test("the edges of a shape, by the side they face", () => {
  const ring = [[0, 0], [48, 0], [48, 16], [38, 16], [38, 24], [20, 24.01], [0, 24]].map(([x, y]) => ({ x: x * IN, y: y * IN }));
  for (const shape of [ring, [...ring].reverse()]) {
    const edges = edgesOf(shape).map((e) => `${e.side} ${Math.round(e.length / IN)}${e.odd ? " odd" : ""}`).sort();
    // The point on the straight top is no corner.
    expect(edges).toEqual(["bottom 48", "left 24", "right 16", "right 8 odd", "top 10 odd", "top 38"]);
  }
  const slant = edgesOf([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 800, y: 600 }, { x: 0, y: 600 }]);
  expect(slant.map((e) => [e.side, e.odd])).toEqual([["bottom", false], ["right", true], ["top", false], ["left", false]]);
});

test("fasteners are never further apart than given, and a short edge gets one", () => {
  expect([48, 36, 35.9, 36.1, 3].map((l) => placesOn(l, 16, 2))).toEqual([4, 3, 3, 4, 1]);
  expect(placesOn(32, 16, 0)).toBe(3);
});

test("lengths of a profile: with the saw cut, and joints in edges that are longer", () => {
  expect(sticksFor([{ length: 1000, count: 6 }], 3000, 0)).toEqual({ sticks: 2, joined: 0 });
  expect(sticksFor([{ length: 1000, count: 6 }], 3000, 3)).toEqual({ sticks: 3, joined: 0 });
  expect(sticksFor([{ length: 2000, count: 3 }, { length: 990, count: 3 }], 3000, 3)).toEqual({ sticks: 3, joined: 0 });
  expect(sticksFor([{ length: 7000, count: 2 }], 3000, 3)).toEqual({ sticks: 5, joined: 2 });
  // As many as one by one.
  let seed = 7;
  const r = (k: number) => (seed = (seed * 16807) % 2147483647) % k;
  for (let t = 0; t < 40; t++) {
    const pieces = Array.from({ length: 8 }, () => ({ length: 200 + r(2700), count: 1 + r(9) }));
    const rooms: number[] = [];
    for (const l of pieces.flatMap((p) => Array<number>(p.count).fill(p.length)).sort((a, b) => b - a)) {
      const i = rooms.findIndex((v) => v + 0.01 >= l);
      if (i < 0) rooms.push(3000 - l - 3);
      else rooms[i] -= l + 3;
    }
    expect(sticksFor(pieces, 3000, 3).sticks).toBe(rooms.length);
  }
});

test("without an answer there are feet of edge, two questions that hold no panel, and no number to order by", async () => {
  const d = await jobOf();
  const c = edgeCount(d.lists[0].list);
  expect(c.edge).toBeCloseTo(EDGE, 0);
  expect([c.profile, c.fasteners, c.sticks]).toEqual([null, null, null]);
  const asks = d.items.filter((q) => /metal profile|clips, screws/.test(q.text));
  expect(asks.map((q) => [q.ask, q.holds.length])).toEqual([[true, 0], [true, 0]]);
  expect(asks[0].text).toContain("171.0 ft");
  expect(d.summary).toContain("Edge profile: NOT GIVEN");
  // A tick is no answer to these.
  expect((await jobOf(undefined, { answered: asks.map(wordingOf) })).message).toContain("metal profile");
});

test("a part of the answer is still open, and names what is missing", async () => {
  const d = await jobOf({ profile: [...all], fasteners: [...all], spacing: 16 * IN });
  const c = edgeCount(d.lists[0].list);
  expect(c.profile).toBeCloseTo(EDGE, 0);
  expect(c.fasteners).toBeNull();
  expect(c.missing).toEqual(["how far the first one is from a corner"]);
  expect(d.message).toContain("How long are the profiles");
  expect(d.message).toContain("I still need to know how far the first one is from a corner.");
  expect(d.message).not.toContain("how far apart they are");
});

test("what is given is counted by size and wall, and notches are asked about", async () => {
  const given: CutHardware = { profile: [...all], stick: 288 * IN, fasteners: ["left", "right"], spacing: 16 * IN, end: 2 * IN };
  const d = await jobOf(given);
  const c = edgeCount(d.lists[0].list);
  // 24" sides take 3 each. The notched one has 16" and 8" on its right: 2 and 2.
  expect(c.fasteners).toBe(14 * 6 + 3 + 2 + 2);
  expect(c.odd.fasteners).toBe(2);
  expect(c.sticks).toBeGreaterThanOrEqual(Math.ceil(EDGE / given.stick!));
  expect(d.message).toMatch(/1 panel \(P-\d+\) has a notch or a slanted edge\. Does the profile and do the fasteners also run along those edges\? .* 169\.5 ft of profile instead of 171\.0 ft and 89 fasteners instead of 91\./);
  expect(d.summary).toMatch(/Edge profile: 171\.0 ft .* NOT FINAL: the notches/);
  const book = Object.values(unzipSync(d.files.find((f) => /cut list\.xlsx$/.test(f.name))!.data as Uint8Array)).map((b) => strFromU8(b)).join("\n");
  expect(book).toContain('name="Edges and fasteners"');
  // On that tab and on the one per wall.
  expect(book.split("<v>91</v>").length - 1).toBe(2);
  expect(d.result.colors[0]).toMatchObject({ fasteners: 91 });
});

test("none and shared are answers too", async () => {
  const none = await jobOf({ profile: [], fasteners: [] });
  expect(none.message).not.toMatch(/profile|clips/);
  expect(edgeCount(none.lists[0].list)).toMatchObject({ profile: 0, fasteners: 0, missing: [] });
  const shared = await jobOf({ profile: "shared", fasteners: [] });
  expect(shared.message).not.toContain("profile");
  const sc = edgeCount(shared.lists[0].list);
  expect(sc.profile).not.toBeNull();
  expect(sc.profile!).toBeGreaterThanOrEqual(sc.edge / 2);
  expect(sc.profile!).toBeLessThan(sc.edge);
  expect(shared.summary).toContain("shared joint");
  expect(sc.notes.profile).toContain("how many to order is still open");
  // With the length it is sold in, the pieces are packed into lengths.
  const bought = edgeCount((await jobOf({ profile: "shared", fasteners: [], stick: 7315.2 })).lists[0].list);
  expect(bought.sticks).toBeGreaterThanOrEqual(Math.ceil(sc.profile! / 7315.2));
  expect(bought.sticks).toBeLessThanOrEqual(Math.ceil((2 * sc.profile!) / 7315.2) + 1);
  expect(bought.notes.profile).toContain(`${bought.sticks} length`);
});

test("noNotches excludes notch and slanted edges from profile and fasteners", async () => {
  const given: CutHardware = { profile: [...all], fasteners: ["left", "right"], spacing: 16 * IN, end: 2 * IN, noNotches: true };
  const d = await jobOf(given);
  const c = edgeCount(d.lists[0].list);
  expect(c.fasteners).toBe(14 * 6 + 3 + 2);
  expect(c.profile!).toBeLessThan(c.edge);
  expect(c.notes.profile).toContain("Notches and slanted edges are left out.");
  expect(c.notes.fasteners).toContain("Notches and slanted edges are left out.");
});

test("as typed, saved, and moved from a job to the window", async () => {
  expect(hardwareArg({ profile: "sides", fasteners: "top, bottom", fastenerSpacing: '16"', fastenerEnd: 0 })).toEqual({ profile: ["left", "right"], fasteners: ["top", "bottom"], spacing: 16 * IN, end: 0 });
  expect(hardwareArg({ fastenerEnd: '2"' }, { spacing: 400 })).toEqual({ spacing: 400, end: 2 * IN });
  for (const wrong of [{ profile: "round" }, { fasteners: "shared" }, { fastenerSpacing: 16 }, { fastenerSpacing: 0 }, { profileLength: "24" }]) expect(() => hardwareArg(wrong)).toThrow();
  const pdf = { name: "wall.pdf", bytes: 10, print: "0123456789abcdef" };
  const extras = [{ hardware: { profile: [], fasteners: ["left" as const], end: 0 } }];
  expect(readCutFixes([{ pdf, extras }])[0].extras).toEqual(extras);
  expect(readCutFixes([{ pdf, extras: [{ hardware: { profile: ["up"], spacing: -1 } }] }])).toEqual([]);
  // A color with a rule of its own keeps the others of the job.
  const set = { colors: [{ color: "oak", profile: "none" }], profile: "all", fasteners: "all", fastenerSpacing: '16"', fastenerEnd: '2"' };
  const run = (await runListJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set }))!;
  expect(run.done.lists[0].list.hardware).toEqual({ profile: [], fasteners: [...all], spacing: 16 * IN, end: 2 * IN });
  const moved = rulesToFixes(run.job, undefined, pdf);
  expect(moved.file.colors![0]).toEqual({ color: "oak" });
  expect(moved.file.profile).toBeUndefined();
  const again = (await runListJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", old: moved.file, fixes: moved.fixes! }))!;
  expect(again.done.lists[0].list.hardware).toEqual(run.done.lists[0].list.hardware);
  expect(again.changes).toEqual([]);
});

test("cornerPieces counts outside and inside corners regardless of winding", () => {
  const notched = [[0, 0], [48, 0], [48, 16], [38, 16], [38, 24], [0, 24]].map(([x, y]) => ({ x: x * IN, y: y * IN }));
  expect(cornerPieces(notched)).toEqual({ outside: 5, inside: 1 });
  expect(cornerPieces([...notched].reverse())).toEqual({ outside: 5, inside: 1 });
  expect(cornerPieces([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }])).toEqual({ outside: 4, inside: 0 });
});

test("readCutFixes preserves valid per-side sheet margins and ignores malformed ones", () => {
  const pdf = { name: "wall.pdf", bytes: 10, print: "0123456789abcdef" };
  const margins = { left: 10, right: 15, top: 20, bottom: 25 };
  expect(readCutFixes([{ pdf, extras: [{ stock: { width: 1200, height: 2400, margins } }] }])[0].extras![0].stock?.margins).toEqual(margins);
  expect(readCutFixes([{ pdf, extras: [{ stock: { width: 1200, height: 2400, margins: { left: 10 } } }] }])[0].extras![0].stock?.margins).toBeUndefined();
});

test("notches left out, or said to count, are not asked about again", async () => {
  const given: CutHardware = { profile: [...all], stick: 288 * IN, fasteners: ["left", "right"], spacing: 16 * IN, end: 2 * IN };
  for (const noNotches of [true, false]) {
    const d = await jobOf({ ...given, noNotches });
    expect(d.message).not.toContain("also run along those edges");
    expect(d.summary).not.toContain("NOT FINAL: the notches");
    expect(edgeCount(d.lists[0].list).fasteners).toBe(noNotches ? 89 : 91);
  }
});

test("shared profile with noNotches clamps to half of non-odd edges, not total edges", () => {
  // A diamond has 4 slanted (odd) edges; with noNotches, non-odd edge length is 0.
  const diamond = [{ x: 500, y: 0 }, { x: 1000, y: 500 }, { x: 500, y: 1000 }, { x: 0, y: 500 }];
  const c = edgeCount({
    units: "mm",
    hardware: { profile: "shared", noNotches: true },
    sizes: [{ id: "P-1", width: 1000, height: 1000, count: 1, rect: false }],
    pieces: [{ id: "P-1", out: false, shape: diamond, page: 1, box: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, width: 1000, height: 1000 }],
  });
  expect(c.odd.edge).toBeCloseTo(c.edge, 4);
  expect(c.profile).toBe(0);
});
