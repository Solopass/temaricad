// Which panels of a job wait for an answer, and which a person released. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { type ListRun, openOf, runJob } from "../src/state/jobFile";
import { countText, reachOf, stateName, statesOf } from "../src/state/openQuestions";
import { GRAY, OAK, cutSheet } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
type Input = Parameters<typeof runJob>[0];
const runOf = async (bytes: Uint8Array, set: Input["set"], more: Partial<Input> = {}) => (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set, ...more })) as ListRun;
/** Rows of the same wall: the third panel of the first row is written 2" shorter than it is drawn. */
const wall = () => {
  const s = new Sheet(48).board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS");
  for (let i = 0; i < 4; i++) s.board(i * 48.5, 0, 48, 30, OAK).dim(i * 48.5, i * 48.5 + 48, -14, i === 2 ? '46"' : '48"');
  for (let i = 0; i < 4; i++) s.board(i * 60.5, 200, 60, 30, OAK).dim(i * 60.5, i * 60.5 + 60, 186, '60"');
  return pdfOf(s.text([90, -60], "WEST ELEVATION", 14));
};
const RULES = { colors: [{ color: "oak", name: "Oak" }], fold: '1"', waste: 0, sheet: "62x120in", gap: '1/4"', margin: '1/2"', turn: false } satisfies Input["set"];
const waiting = (r: ListRun) => [...r.done.states].filter(([, s]) => s.waits.length).map(([k]) => k).sort();
const about = (r: ListRun, what: RegExp) => r.done.items.find((q) => what.test(q.text))!;

test("what can't be told holds every panel, and an unknown panel waits", () => {
  const panels = [0, 100, 200].map((x, i) => ({ key: `1:${x}`, page: i < 2 ? 1 : 2, box: { minX: x, maxX: x + 50, minY: 0, maxY: 20 } }));
  const places = [{ page: 1, box: { minX: 90, maxX: 160, minY: 60, maxY: 70 } }];
  const keys = (holds: Parameters<typeof reachOf>[0]["holds"], ask?: string) => reachOf({ holds, places, ...(ask ? { ask } : {}) }, panels).map((p) => p.key);
  expect(keys(undefined, "What is this?")).toHaveLength(3);
  expect(keys(undefined)).toEqual([]);
  expect(keys("places")).toEqual([]);
  // A size above the panels is about those between its ends.
  expect(keys("wide")).toEqual(["1:100"]);
  expect(keys({ pages: [2] })).toEqual(["1:200"]);
  expect(stateName(undefined)).toBe("waiting");
  expect(statesOf([{ no: 3, ask: true, holds: ["1:0", "1:0", "9:9"] }], ["1:0", "1:100"]).get("1:0")).toEqual({ waits: [3] });
  expect(countText({ panels: 3, open: 1, waiting: 2, released: 0 })).toBe("Of 3 panels: 1 without an open question, 2 waiting for an answer.");
});

test("one answer frees exactly the panels it was about", async () => {
  const bytes = wall();
  const { fold: _f, ...unfolded } = RULES;
  const a = await runOf(bytes, { ...unfolded, cuts: true });
  expect(a.done.states.size).toBe(8);
  // Nobody has said anything about folds: that holds all.
  expect(waiting(a)).toHaveLength(8);
  const size = about(a, /46"/);
  expect(size.holds.length).toBeLessThan(4);
  expect(a.done.summary).toContain("All 8 panels wait for an answer.");
  // Ticked without the amount, it is still asked and holds all, also when an older version kept the tick.
  const ticked = await runOf(bytes, undefined, { old: a.job, answered: [about(a, /fold back/).no] });
  expect(waiting(ticked)).toHaveLength(8);
  const older = await runOf(bytes, undefined, { old: { ...a.job, answered: [about(a, /fold back/).text] } });
  expect(about(older, /fold back/).holds).toHaveLength(8);
  // With the amount, only what a fold takes off is new to ask, and it holds all as well until it is given.
  const b = await runOf(bytes, { fold: '1"' }, { old: ticked.job, answered: [] });
  const still = await runOf(bytes, undefined, { old: b.job, answered: [about(b, /one fold take off/).no] });
  expect(waiting(still)).toHaveLength(8);
  await expect(runOf(bytes, { bend: '2"' }, { old: b.job })).rejects.toThrow("at most 20 mm");
  const c = await runOf(bytes, { bend: '1/16"' }, { old: still.job });
  expect(waiting(c)).toEqual([...size.holds].sort());
  expect(c.changes!.join("\n")).toMatch(/\d panels? waits? for an answer, before 8\. Without an open question now: P-/);
  const names = Object.keys(unzipSync(c.files.find((f) => f.name === "Cutting files.zip")!.data as Uint8Array));
  expect(new Set(names.filter((f) => f.endsWith(".dxf")).map((f) => f.split("/")[0]))).toEqual(new Set(["Waiting for an answer", "No open question"]));
  expect(names).toContain("Waiting for an answer/Cutting list of this folder.xlsx");
  expect(c.files.map((f) => f.name)).toContain("Oak open questions.pdf");
  expect(c.done.lists[0].open.sizes.reduce((s, q) => s + q.open + q.waiting, 0)).toBe(8);
  const d = await runOf(bytes, undefined, { old: c.job, answered: [about(c, /46"/).no] });
  expect(waiting(d)).toEqual([]);
  // The program never says that a panel is ready.
  expect(d.done.summary).not.toMatch(/ready/i);
  expect(d.done.summary).toContain("No open question does not mean that a panel is right.");
});

test("a person releases panels, and hears when a released one is not what it was", async () => {
  const bytes = wall();
  const a = await runOf(bytes, RULES);
  const held = new Set(waiting(a));
  const { pieces, sizes } = a.done.lists[0].list;
  const free = sizes.find((s) => s.width > 59 * 25.4)!;
  const stuck = pieces.find((p) => held.has(p.key))!;
  expect(a.job.released).toBeUndefined();
  await expect(runOf(bytes, undefined, { old: a.job, release: `${free.id}, P-99` })).rejects.toThrow("no panel P-99");
  // Nothing of a number that only has waiting panels.
  if (pieces.filter((p) => p.id === stuck.id).every((p) => held.has(p.key))) await expect(runOf(bytes, undefined, { old: a.job, release: stuck.id })).rejects.toThrow(`${stuck.id} waits for no.`);
  const b = await runOf(bytes, undefined, { old: a.job, release: free.id.toLowerCase() });
  expect(b.job.released!["OAK PANELS"]).toMatchObject([{ panel: free.id, count: 4 }]);
  expect(b.changes!.join()).toContain("4 panels released by you, before 0.");
  // All is all that nothing holds.
  const all = await runOf(bytes, undefined, { old: b.job, release: "all" });
  expect(all.done.lists[0].open.sizes.reduce((s, q) => s + q.released, 0)).toBe(8 - held.size);
  // Another fold is another cut size.
  const c = await runOf(bytes, { fold: '2"' }, { old: b.job });
  expect(c.changes![0]).toMatch(/^STOP, a released panel has changed\. P-\d was released as/);
  expect(c.done.summary).toContain("STOP: RELEASED PANELS HAVE CHANGED");
  expect(c.done.lists[0].open.sizes.every((q) => !q.released)).toBe(true);
  // It is said until it is taken back or released again.
  const d = await runOf(bytes, undefined, { old: c.job });
  expect(d.done.lists[0].open.recalled).toHaveLength(1);
  const e = await runOf(bytes, undefined, { old: d.job, release: "none" });
  expect(e.job.released).toBeUndefined();
  expect(e.done.lists[0].open.recalled).toEqual([]);
  // A new question about a released panel takes it back too.
  const { waste: _w, fold: _f, ...less } = b.job;
  const f = await runOf(bytes, undefined, { old: less as typeof b.job });
  expect(waiting(f)).toHaveLength(8);
  expect(f.done.lists[0].open.recalled.join()).toContain(free.id);
});

test("two colors: numbers start again, so a color goes before them", async () => {
  const bytes = pdfOf(cutSheet());
  const a = await runOf(bytes, { ...RULES, colors: [{ color: "oak", name: "Oak" }, { color: "slate", name: "Slate" }], fold: "0" });
  await expect(runOf(bytes, undefined, { old: a.job, release: "P-1" })).rejects.toThrow('"Oak: P-1"');
  await expect(runOf(bytes, undefined, { old: a.job, release: "Walnut: P-1" })).rejects.toThrow('No color of this job is called "Walnut"');
  const b = await runOf(bytes, undefined, { old: a.job, release: "Slate: all" });
  expect(Object.keys(b.job.released!)).toEqual([a.done.lists[1].color]);
});

test("what is to look at holds panels too, and is settled by its number; jobs of older versions still open", async () => {
  // White over the edge of the third panel, as a label paints it: its size is not certain.
  const s = new Sheet(48).board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS");
  for (let i = 0; i < 5; i++) s.board(i * 60.5, 0, 60, 24, OAK).dim(i * 60.5, i * 60.5 + 60, -14, '60"');
  const bytes = pdfOf(s.fill([[121, 18], [181.5, 18], [181.5, 30], [121, 30]], "1 1 1", true).dim(0, 24, -14, '24"', true).dim(0, 24, 309, '24"', true));
  const a = await runOf(bytes, RULES);
  const looks = openOf(a.job.last).filter((q) => !q.ask);
  expect(looks.length).toBeGreaterThan(0);
  for (const q of looks) expect(q.holds).toBeGreaterThan(0);
  expect(waiting(a)).toHaveLength(1);
  const all = openOf(a.job.last).map((q) => q.no);
  const b = await runOf(bytes, undefined, { old: a.job, answered: all });
  expect(waiting(b)).toEqual([]);
  await expect(runOf(bytes, undefined, { old: b.job, answered: [99] })).rejects.toThrow("no question 99");
  const { holds: _h, looks: _l, ...last } = a.job.last!;
  const old = { ...a.job, last: { ...last, result: { colors: last.result.colors.map(({ open: _o, waiting: _w, released: _r, ...c }) => c) } } };
  expect(openOf(old.last).every((q) => q.holds === undefined)).toBe(true);
  expect((await runOf(bytes, undefined, { old })).changes).toEqual([]);
});

test("the spreadsheet says for every number how many wait and for what", async () => {
  const a = await runOf(wall(), RULES);
  const book = Object.values(unzipSync(a.files.find((f) => f.name.endsWith("cut list.xlsx"))!.data as Uint8Array)).map((b) => strFromU8(b)).join("\n");
  expect(book).toContain('<sheet name="What waits"');
  expect(book).toContain("Waiting for an answer");
});

test("the trimmed edge of a sheet holds the panels that may not fit any more, until its amount is given", async () => {
  const bytes = wall();
  const { margin: _m, ...rules } = RULES;
  const open = { ...rules, sheet: "64x64in" };
  const a = await runOf(bytes, open);
  const trim = about(a, /trimmed off each edge/);
  // With its folds the 60" panel is nearly as wide as the sheet; the 48" one has room.
  expect(trim.holds).toHaveLength(4);
  const ticked = await runOf(bytes, undefined, { old: a.job, answered: [trim.no] });
  expect(about(ticked, /trimmed off each edge/).holds).toHaveLength(4);
  const none = await runOf(bytes, { margin: 0 }, { old: a.job });
  expect(none.done.items.some((q) => /trimmed off each edge/.test(q.text))).toBe(false);
  const some = await runOf(bytes, { margin: '1 1/2"' }, { old: a.job });
  expect(about(some, /not fit on a full sheet/).holds).toHaveLength(4);
});
