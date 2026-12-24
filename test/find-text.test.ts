// Find and replace for words, through the commands and on its own.
import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { findText, finder, foundWords, replaceWords } from "../src/state/findText";

const session = () => {
  const s = new Session({ ...newDocument(), units: "mm" });
  const run = (name: string, args: Record<string, unknown> = {}) => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as Record<string, any>;
  };
  return { s, run };
};
const texts = (s: InstanceType<typeof Session>) => s.doc.entities.flatMap((e) => (e.kind === "text" ? [e.text] : []));

describe("finding words", () => {
  const all = (text: string, find: string, o = {}) => text.match(finder(find, o)!)?.length ?? 0;
  test("signs mean themselves", () => {
    expect(all('6" (150 mm) + 1/4" [TYP.]', "(150 mm)")).toBe(1);
    expect(all("a.b axb", "a.b")).toBe(1);
    expect(replaceWords("PRICE", finder("price")!, "$& $1")).toBe("$& $1");
  });
  test("capitals and whole words", () => {
    expect(all("Door INDOOR door", "door")).toBe(3);
    expect(all("Door INDOOR door", "door", { matchCase: true })).toBe(1);
    expect(all("Door INDOOR door", "door", { wholeWords: true })).toBe(2);
    expect(all("PORTÉE", "PORT", { wholeWords: true })).toBe(0);
  });
  test("a space finds a line break, which stays", () => {
    expect(replaceWords("ZINC\nPANEL here", finder("zinc panel")!, "STEEL SHEET")).toBe("STEEL\nSHEET here");
    expect(replaceWords("ZINC\nPANEL here", finder("zinc panel")!, "STEEL")).toBe("STEEL here");
  });
  test("nothing to look for finds nothing", () => expect(finder("  ")).toBeNull());
});

describe("replacing words everywhere", () => {
  const drawing = () => {
    const x = session();
    const { run } = x;
    run("draw.text", { text: "ZINC wall", at: [0, 0] });
    run("draw.callout", { text: "zinc cap", tip: [0, 0], at: [50, 50] });
    run("draw.dim", { type: "horizontal", from: [0, 0], to: [100, 0], at: [50, 20], text: "<> ZINC" });
    run("draw.table", { rows: [["FINISH:", "ZINC"], ["CORE:", "zinc-free"]], at: [0, 500] });
    run("layout.add", { name: "Zinc sheet" });
    run("sheet.text", { layout: "Zinc sheet", text: "1. ZINC is to be washed", at: [20, 100], width: 60 });
    return x;
  };
  test("each kind of place, as one step that can be undone", () => {
    const { s, run } = drawing();
    const before = JSON.stringify(s.doc);
    expect(run("text.find", { find: "zinc" }).found).toBe(7);
    expect(run("text.replace", { find: "zinc", replace: "STEEL" })).toEqual({ replaced: 7 });
    expect(run("text.find", { find: "zinc" }).found).toBe(0);
    expect(texts(s)).toEqual(expect.arrayContaining(["STEEL wall", "STEEL cap", "STEEL", "STEEL-free"]));
    const l = s.doc.layouts![0];
    expect(l.name).toBe("STEEL sheet");
    expect(l.notes![0]).toMatchObject({ text: "1. STEEL is to be washed", wrap: 60, hang: true });
    // The table is still one that can be opened.
    const carrier = s.doc.entities.find((e) => e.kind === "text" && e.table)!;
    expect(run("table.info", { id: carrier.id })).toMatchObject({ rows: [["FINISH:", "STEEL"], ["CORE:", "STEEL-free"]] });
    run("undo");
    expect(JSON.stringify(s.doc)).toBe(before);
  });
  test("several places in one tab name or table count once each", () => {
    const { s, run } = session();
    run("draw.table", { rows: [["a a", "b"], ["a", "c"]], title: "a", at: [0, 0] });
    expect(run("text.replace", { find: "a", replace: "aa" }).replaced).toBe(4);
    expect(texts(s)).toEqual(["aa", "aa aa", "b", "aa", "c"]);
  });
  test("locked words stay, and are named", () => {
    const { s, run } = session();
    const id = "t1";
    run("draw.text", { id, text: "zinc", at: [0, 0] });
    run("lock", { ids: [id] });
    const r = run("text.replace", { find: "zinc", replace: "steel" });
    expect(r.replaced).toBe(0);
    expect(r.skipped).toMatchObject([{ id, text: "zinc", count: 1 }]);
    expect(texts(s)).toEqual(["zinc"]);
    expect(foundWords(findText(s.doc, "zinc"))).toBe("Found 1 time. It can't be replaced: 1 locked, or on a locked or hidden layer.");
    run("draw.text", { text: "zinc zinc", at: [0, 0] });
    expect(foundWords(findText(s.doc, "zinc"))).toBe("Found 3 times in 2 places. 1 of them can't be replaced: 1 locked, or on a locked or hidden layer.");
    expect(foundWords(findText(s.doc, "tin"))).toBe("Not found.");
  });
  test("words that end up empty are taken away", () => {
    const { s, run } = session();
    run("draw.text", { text: "zinc", at: [0, 0] });
    run("draw.text", { text: "zinc wall", at: [0, 0] });
    run("text.replace", { find: "zinc", replace: "" });
    expect(texts(s)).toEqual([" wall"]);
  });
  test("two tabs never get one name", () => {
    const { s, run } = session();
    run("layout.add", { name: "Sheet A" });
    run("layout.add", { name: "Sheet B" });
    expect(run("text.replace", { find: "sheet b", replace: "Sheet A" }).replaced).toBe(0);
    expect(s.doc.layouts!.map((l) => l.name)).toEqual(["Sheet A", "Sheet B"]);
  });
  test("symbols and the title block", () => {
    const { s, run } = session();
    const id = "t1";
    run("draw.text", { id, text: "ZINC", at: [0, 0] });
    run("symbol.make", { ids: [id], name: "Tag" });
    s.commit({ label: "t", ops: [{ op: "docProps", before: {}, after: { titleBlock: { title: "Zinc house", drawnBy: "", date: "", scale: "", sheetNo: "1", revisions: [{ no: "1", date: "", text: "zinc added" }] } } }] });
    expect(run("text.replace", { find: "zinc", replace: "steel" }).replaced).toBe(3);
    expect(s.doc.symbols.at(-1)!.entities).toMatchObject([{ text: "steel" }]);
    expect(s.doc.titleBlock).toMatchObject({ title: "steel house", revisions: [{ text: "steel added" }] });
  });
  test("a panel layout's own labels are left alone, and it can still be drawn again", () => {
    const { s, run } = session();
    run("draw.panels", { width: 6000, height: 3000, at: [0, 0], panelWidth: 1500, panelHeight: 1500 });
    const words = texts(s);
    const label = words.find((w) => /^[A-Z]/.test(w))!;
    const r = run("text.replace", { find: label, replace: "XX" });
    expect(r.replaced).toBe(0);
    expect(r.skipped.length).toBeGreaterThan(0);
    expect(texts(s)).toEqual(words);
    // Said before anything is replaced.
    expect(foundWords(findText(s.doc, label))).toMatch(/^Found .* can('t)? be replaced: \d+ drawn by the program .*Panel Layout\.$/);
  });
});

describe("words on a sheet, by command", () => {
  test("add, list, change and delete", () => {
    const { s, run } = session();
    run("layout.add", { name: "S1" });
    const { id } = run("sheet.text", { layout: "S1", text: "GENERAL NOTES", at: [20, 200], height: 5 });
    run("sheet.text.edit", { layout: "S1", id, width: 80, text: "NOTES" });
    expect(run("sheet.texts", { layout: "S1" }).texts).toMatchObject([{ id, text: "NOTES", at: [20, 200], height: 5, width: 80 }]);
    expect(s.doc.entities.length).toBe(0);
    run("sheet.text.delete", { layout: "S1", id });
    expect(s.doc.layouts![0].notes).toBeUndefined();
    run("undo");
    expect(s.doc.layouts![0].notes!.length).toBe(1);
    expect(execute(s, "sheet.text", { layout: "S1", text: "x", at: [0, 0], id }).ok).toBe(false);
    expect(run("sheet.text", { layout: "S1", text: "x", at: [-5, 0] }).warnings).toHaveLength(1);
  });
});
