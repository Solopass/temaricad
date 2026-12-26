// Notes for the AI: they mark a place, keep to it, say what they are about, and never leave the program with a plot or an export.
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../src/api/commands";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/registry";
import { Session, newDocument } from "../src/api/session";
import { run as runTcad } from "../src/cli/run";
import { exportDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { shapeAt } from "../src/state/aiNotes";
import { panelsFromPdf } from "../src/state/panelsFromPdf";
import { storeSession } from "../src/state/storeSession";
import { useDocumentStore } from "../src/state/useDocumentStore";
import { newId } from "../src/api/session";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

type Data = any; // eslint-disable-line @typescript-eslint/no-explicit-any
function start() {
  const s = new Session(newDocument());
  const go = (c: string, a: object = {}) => execute(s, c, a as Record<string, unknown>);
  const run = (c: string, a: object = {}): Data => {
    const r = go(c, a);
    if (!r.ok) throw new Error(`${c}: ${r.error.message}`);
    return r.data;
  };
  const no = (c: string, a: object = {}) => {
    const r = go(c, a);
    return r.ok ? "" : r.error.message;
  };
  return { s, run, no };
}

test("asked, questioned, answered, done, and all of it in the file and in undo", () => {
  const { s, run, no } = start();
  run("draw.rect", { from: [0, 0], to: [1000, 500], id: "a" });
  expect(run("note.add", { text: " make this higher ", on: ["a"] })).toEqual({ note: 1, state: "open", said: [{ by: "person", text: "make this higher" }] });
  run("note.add", { text: "skip this", box: [["2000", 0], [1500, 300]] });
  expect(run("note.ask", { no: 1, text: "How high?" }).state).toBe("question");
  expect(run("note.list")).toMatchObject({ open: 1, questions: 1, done: 0 });
  expect(run("note.answer", { no: 1, text: "600" }).state).toBe("open");
  run("note.done", { no: 1, did: "It is 600 high.", changed: ["a"], check: true });
  expect(run("note.list").notes.map((n: Data) => n.note)).toEqual([2]);
  const [one] = run("note.list", { all: true }).notes;
  expect(one).toMatchObject({ state: "done", check: true, changed: ["a"] });
  expect(one.said.map((x: Data) => x.by)).toEqual(["person", "ai", "person", "ai"]);

  const back = parseDocument(serializeDocument(s.doc));
  expect(back.warnings).toEqual([]);
  expect(back.doc.aiNotes).toEqual(s.doc.aiNotes!);
  // Not right after all: open again, without what was said to have changed.
  const again = run("note.answer", { no: 1, text: "no, 700" });
  expect([again.state, again.check, again.changed]).toEqual(["open", undefined, undefined]);
  s.undo();
  expect(s.doc.aiNotes![0].state).toBe("done");

  expect(no("note.done", { no: 9, did: "x" })).toContain("There are 1, 2");
  expect(no("note.add", { text: "   ", at: [0, 0] })).toContain("Write what");
  expect(no("note.add", { text: "x" })).toContain("Give one of");
  expect(no("note.add", { text: "x", on: ["zz"] })).toContain("zz");
  expect(run("note.remove", { done: true }).removed).toEqual([1]);
  expect(run("note.remove", { no: 2 }).removed).toEqual([2]);
  expect(s.doc.aiNotes).toBeUndefined();
});

test("a damaged note is left out and the rest stays", () => {
  const { s, run } = start();
  run("note.add", { text: "fine", at: [1, 2] });
  const file = JSON.parse(serializeDocument(s.doc));
  file.document.aiNotes.push(null, { no: 1, box: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, said: [{ text: "twice" }] }, { no: 3, box: { minX: 5, minY: 0, maxX: 1, maxY: 1 }, said: [{ text: "x" }] }, { no: 4, box: { minX: 0, minY: 0, maxX: 1, maxY: 1 }, said: [] });
  const r = parseDocument(JSON.stringify(file));
  expect(r.doc.aiNotes).toEqual(s.doc.aiNotes!);
  expect(r.warnings.join()).toContain("4 damaged note(s)");
});

test("the mark follows its object, and stays where it was when that is gone", () => {
  const { run } = start();
  run("draw.rect", { from: [0, 0], to: [1000, 500], id: "a" });
  run("note.add", { text: "x", on: ["a"] });
  run("move", { ids: ["a"], by: [100, 0] });
  const marks = () => run("note.list").notes[0].marks;
  expect(marks()).toMatchObject({ box: [100, 0, 1100, 500], objects: [{ id: "a", kind: "rect" }] });
  run("delete", { ids: ["a"] });
  expect(marks()).toMatchObject({ gone: true, box: [0, 0, 1000, 500], objects: [] });
});

test("nothing that prints or exports shows a note, unless a picture is asked to", () => {
  const { s, run } = start();
  run("draw.rect", { from: [0, 0], to: [1000, 500], id: "a" });
  const before = [exportDxf(s.doc, s.index.ctx!), run("export.svg").content, run("export.pdf").content];
  run("note.add", { text: "SECRETWORDS", box: [[-500, -500], [3000, 3000]] });
  expect([exportDxf(s.doc, s.index.ctx!), run("export.svg").content, run("export.pdf").content]).toEqual(before);
  const seen = run("export.svg", { notes: true }).content;
  expect(seen).toContain(">1</text>");
  expect(seen).not.toBe(before[1]);
});

describe("panels", () => {
  test("a note on one panel of a layout names that panel and the layout to change", () => {
    const { s, run } = start();
    run("draw.panels", { width: "20'", height: "12'", panelWidth: "4'", panelHeight: "6'", group: "north", at: [0, 0] });
    const panels = run("note.add", { text: "all", on: ["north"] }) && run("note.list").notes[0].marks.panels;
    expect(panels.length).toBeGreaterThan(5);
    const p = { x: 300, y: 300 };
    const place = shapeAt(s.doc, s.index.ctx, p)!;
    expect(place.box.maxX - place.box.minX).toBeLessThan(1300);
    run("note.add", { text: "this one", on: place.on });
    run("note.add", { text: "here", at: [p.x, p.y] });
    const [, two, three] = run("note.list").notes;
    expect(two.marks.panels).toHaveLength(1);
    expect(two.marks.panels[0].group).toBe("north");
    expect(two.marks.groups).toEqual([{ id: "north", is: "panel layout" }]);
    expect(three.marks.panels).toEqual(two.marks.panels);
  });

  test("on a PDF: the page, the place on it in points, the words there and the panel", async () => {
    const sheet = new Sheet(48).rect(0, 0, 60, 80).text([30, 50], "M-1").rect(61, 0, 40, 80).text([81, 50], "M-2").line([0, -10], [90, -10]);
    for (const x of [2, 58, 63, 99]) for (const y of [2.5, 77.5]) sheet.dot([x, y]);
    const pdf = await openPdfHere(pdfOf(sheet));
    const { sheet: page } = await pdf.sheet(1);
    const picture = await pdf.read(1);
    const s = new Session(newDocument());
    const { image, w, h, paper } = picture;
    const made = panelsFromPdf(s.doc, s.index.ctx!, page, { scale: 48 }, newId, { w, h, paper, pdf: { name: "made-up.pdf", page: 1, bytes: 10, print: "0123456789abcdef" } });
    s.commit({ label: "Panels", ops: made.ops });
    s.commit({ label: "Page", ops: [{ op: "docProps", before: {}, after: { underlay: made.under, underlayImage: image } }] });
    // The middle of M-2, 81" and 40" from the corner that stands 144 points in.
    const u = s.doc.underlay!;
    const k = (48 * 25.4) / 72;
    const top = u.at.y + u.h * u.size;
    const [px, py] = [144 + (81 * 72) / 48, 144 + (50 * 72) / 48];
    const at = [u.at.x + px * k, top - (sheet.h - py) * k];
    const r = execute(s, "note.add", { text: "leave out", box: [[at[0] - 200, at[1] - 200], [at[0] + 200, at[1] + 200]] });
    expect(r.ok).toBe(true);
    const { marks } = (execute(s, "note.list") as Data).data.notes[0];
    expect(marks.panels.map((p: Data) => p.number)).toEqual(["M-2"]);
    expect(marks.pdf).toMatchObject({ file: "made-up.pdf", page: 1, words: ["M-2"] });
    const [x, y] = marks.pdf.panel.split(":")[1].split(",").map(Number);
    expect(Math.abs(x - px)).toBeLessThanOrEqual(1);
    expect(Math.abs(y - py)).toBeLessThanOrEqual(1);
    // What the note says goes straight into a correction of the cut list.
    expect(execute(s, "cutlist.omit", { panel: marks.pdf.panel }).ok).toBe(true);
    expect(execute(s, "cutlist.add", { page: marks.pdf.page, color: "#c08040", box: marks.pdf.box }).ok).toBe(true);
    expect(JSON.stringify(s.doc.cutFixes)).toContain("made-up.pdf");
  });
});

test("tcad: notes and undo between runs of the command line",  () => {
  const file = join(mkdtempSync(join(tmpdir(), "notes-")), "a.tcad");
  const cli = (...args: string[]) => {
    const r = runTcad(args);
    if (r.code) throw new Error(JSON.stringify(r));
  };
  cli("new", file);
  cli("note.add", file, "--text", "skip this wall", "--at", "0,0");
  const saved = () => JSON.parse(readFileSync(file, "utf8")).document.aiNotes;
  expect(saved()).toHaveLength(1);
  cli("undo", file);
  expect(saved()).toBeUndefined();
  cli("redo", file);
  expect(saved()).toHaveLength(1);
});

describe("the local AI", () => {
  const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
  const tool = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<Data>;
  const S = () => useDocumentStore.getState();
  const add = (text: string) => execute(storeSession, "note.add", { text, at: [0, 0] });
  beforeEach(() => S().load(newDocument()));

  test("what changed for a note is found by the program, and nothing changed is said in red", async () => {
    add("draw a square");
    add("make it blue");
    add("which one?");
    expect((await tool("list_notes")).notes).toHaveLength(3);
    const made = await tool("add_shapes", { shapes: [{ kind: "rect", from: { x: 0, y: 0 }, to: { x: 10, y: 10 } }] });
    expect(await tool("answer_note", { note: 1, did: "Drew it." })).toEqual({ note: 1, state: "done", stillOpen: [2, 3] });
    expect(S().doc.aiNotes![0].changed).toEqual([made.added[0].id]);
    expect(S().doc.aiNotes![0].check).toBeUndefined();
    const lie = await tool("answer_note", { note: 2, did: "It is blue." });
    expect(lie.warnings[0]).toContain("Nothing in the drawing changed");
    expect(S().doc.aiNotes![1].check).toBe(true);
    expect(await tool("answer_note", { note: 3, question: "The left or the right one?" })).toMatchObject({ state: "question", stillOpen: [] });
    await expect(tool("answer_note", { note: 3, did: "Guessed." })).rejects.toThrow(/waits for the user/);
    await expect(tool("answer_note", { note: 1 })).rejects.toThrow(/either did/);
    expect((await tool("list_notes")).hint).toBeDefined();
  });

  test("all notes done first and answered afterwards", async () => {
    const at = (x: number, text: string) => execute(storeSession, "note.add", { text, at: [x, 0] });
    at(0, "a square here");
    at(100, "and one here");
    at(200, "and here");
    await tool("list_notes");
    const square = async (x: number) => (await tool("add_shapes", { shapes: [{ kind: "rect", from: { x: x - 5, y: -5 }, to: { x: x + 5, y: 5 } }] })).added[0].id;
    await square(0);
    const second = await square(100);
    await square(300);
    expect(await tool("answer_note", { note: 1, did: "Drew it." })).not.toHaveProperty("warnings");
    expect(await tool("answer_note", { note: 2, did: "Drew it." })).not.toHaveProperty("warnings");
    expect(S().doc.aiNotes![1]).toMatchObject({ state: "done", changed: [second] });
    // The third square is somewhere else.
    expect((await tool("answer_note", { note: 3, did: "Drew it." })).warnings[0]).toContain("None of the changes");
    expect(S().doc.aiNotes![2].check).toBe(true);
  });

  test("taking something away counts as a change", async () => {
    await tool("add_shapes", { shapes: [{ kind: "rect", name: "box", from: { x: 0, y: 0 }, to: { x: 10, y: 10 } }] });
    add("remove the box");
    await tool("list_notes");
    await tool("delete_entities", { ids: ["box"] });
    expect(await tool("answer_note", { note: 1, did: "Removed it." })).not.toHaveProperty("warnings");
    expect(S().doc.aiNotes![0].check).toBeUndefined();
  });
});
