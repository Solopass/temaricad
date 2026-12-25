// Panel numbers of a PDF page that make room for new holes: moving a word in the page itself, and a whole job with
// underlay.export. All sheets here are invented.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPage } from "../src/io/pdfStamp";
import type { SheetPage, SheetText } from "../src/kernel/sheetPage";
import { readUnderlay } from "../src/kernel/underlay";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

const dir = mkdtempSync(join(tmpdir(), "tcad-move-words-"));
afterAll(() => rmSync(dir, { recursive: true }));

async function read(bytes: Uint8Array): Promise<SheetPage> {
  const p = await openPdfHere(bytes.slice());
  const { sheet } = await p.sheet(1);
  p.close();
  return sheet;
}
const boxOf = (t: SheetText) => {
  const [w, h] = Math.abs(Math.sin(t.angle)) > 0.5 ? [t.h, t.w] : [t.w, t.h];
  return { minX: t.c.x - w / 2, minY: t.c.y - h / 2, maxX: t.c.x + w / 2, maxY: t.c.y + h / 2 };
};
const texts = (s: SheetPage) => s.texts.map((t) => `${t.text.trim()} ${t.c.x.toFixed(1)} ${t.c.y.toFixed(1)}`);
const shapes = (s: SheetPage) => s.shapes.map((x) => `${x.fill} ${x.pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}`);

/** Moves the word `text` of a page by 20, 30. Null when it is not held. */
async function move(body: string, text = "K-1", turn = "") {
  // Of the same length, so that the index stays right. Without its size a page is 612 x 792.
  const file = pdfOf(body);
  const bytes = turn ? Uint8Array.from(Buffer.from(Buffer.from(file).toString("latin1").replace("/MediaBox[0 0 1728 1296]", `/Rotate ${turn}`.padEnd(24)), "latin1")) : file;
  const before = await read(bytes);
  const page = openPage(bytes, 1);
  const boxes = before.texts.map(boxOf);
  const held = page.hold(boxes[before.texts.findIndex((t) => t.text.trim() === text)], boxes);
  if (!held) return null;
  const pdf = page.add([], {}, [{ word: held, by: { x: 20, y: 30 } }]);
  expect(Buffer.from(pdf.subarray(0, bytes.length)).equals(Buffer.from(bytes))).toBe(true);
  return { before, after: await read(pdf), held };
}
/** Everything that is not named stays; what is named moved by 20, 30. */
async function onlyMoves(body: string, moved: { texts: number; shapes: number }, text = "K-1") {
  const r = (await move(body, text))!;
  expect(r).not.toBeNull();
  const shifted = (s: SheetPage): SheetPage => ({ ...s, texts: s.texts.map((t) => ({ ...t, c: { x: t.c.x + 20, y: t.c.y + 30 } })), shapes: s.shapes.map((x) => ({ ...x, pts: x.pts.map((p) => ({ x: p.x + 20, y: p.y + 30 })) })) });
  for (const [of, n] of [[texts, moved.texts], [shapes, moved.shapes]] as const) {
    const [a, b, c] = [of(r.before), of(r.after), of(shifted(r.before))];
    expect(b).toHaveLength(a.length);
    const changed = a.flatMap((x, i) => (x === b[i] ? [] : [i]));
    expect(changed).toHaveLength(n);
    for (const i of changed) expect(b[i]).toBe(c[i]);
  }
  return r;
}

describe("a word moves in the page itself", () => {
  test("with its white box, and what is placed from it stays", async () => {
    await onlyMoves("1 g 96 97 30 12 re f 0 g BT /F 9 Tf 100 100 TD (K-1)Tj 0 -40 TD (K-2)Tj 200 0 Td (WEST)Tj ET 1 g 300 97 30 12 re f 0 G 10 10 m 500 10 l S", { texts: 1, shapes: 1 });
  });
  test("written in pieces, and in a scaled and turned drawing", async () => {
    await onlyMoves("BT /F 9 Tf 100 100 Td (K)Tj (-1)Tj 100 0 Td (EAST)Tj ET", { texts: 1, shapes: 0 });
    await onlyMoves("q 0 2 -2 0 400 100 cm 1 g 48 -2 20 8 re f 0 g BT /F 5 Tf 50 0 Td [(K)-20(-1)]TJ ET Q 0 g BT /F 9 Tf 100 100 Td (K-2)Tj ET", { texts: 1, shapes: 1 });
  });
  test("with a frame, and not the line that runs across", async () => {
    await onlyMoves("0 G 96 96 m 122 96 l 122 111 l 96 111 l h S 110 80 m 110 130 l S BT /F 9 Tf 100 100 Td (K-1)Tj ET", { texts: 1, shapes: 1 });
  });
  test("on a turned page", async () => {
    const r = (await move("1 g 96 97 30 12 re f 0 g BT /F 9 Tf 100 100 Td (K-1)Tj 0 50 Td (K-2)Tj ET", "K-1", "90"))!;
    const [a, b] = [r.before.texts, r.after.texts];
    expect([b[0].c.x - a[0].c.x, b[0].c.y - a[0].c.y].map(Math.round)).toEqual([20, 30]);
    expect(b[1]).toEqual(a[1]);
    expect(r.after.shapes[0].pts[0].x - r.before.shapes[0].pts[0].x).toBeCloseTo(20, 2);
  });
  test("a clip is told, so that it isn't moved out of sight", async () => {
    const r = (await move("q 90 90 60 40 re W n BT /F 9 Tf 100 100 Td (K-1)Tj ET Q"))!;
    expect(r.held.room).toEqual({ minX: 90, minY: 90, maxX: 150, maxY: 130 });
  });

  test("a wider frame is told: it would stay behind, unless it is the panel", async () => {
    const r = (await move("0 G 80 80 60 45 re S 10 10 700 500 re S BT /F 9 Tf 100 100 Td (K-1)Tj ET"))!;
    expect(r.held.loose).toEqual([{ minX: 80, minY: 80, maxX: 140, maxY: 125 }]);
  });

  test.each([
    // Courier: a letter is 0.6 of the size wide. A wide gap makes two words of one operator.
    ["written together with another word", "BT /F 9 Tf 100 100 Td [(K-1)-9000(FIELD CUT)]TJ ET"],
    ["and the other word of such an operator", "BT /F 9 Tf 100 100 Td [(FIELD CUT)-9000(K-1)]TJ ET"],
    ["written twice", "BT /F 9 Tf 100 100 Td (K-1)Tj ET BT /F 9 Tf 100.5 100 Td (K-1)Tj ET"],
    ["over another word", "BT /F 9 Tf 100 100 Td (OLD)Tj ET 1 g 96 97 30 12 re f 0 g BT /F 9 Tf 100 100 Td (K-1)Tj ET"],
    ["underlined", "0 G 100 98 m 116 98 l S BT /F 9 Tf 100 100 Td (K-1)Tj ET"],
    ["in a frame that is drawn with others", "0 G 96 96 26 15 re 300 96 26 15 re S BT /F 9 Tf 100 100 Td (K-1)Tj ET"],
    ["invisible, over a scan", "BT 3 Tr /F 9 Tf 100 100 Td (K-1)Tj ET"],
    ["placed by an operator that also shows it", "BT /F 9 Tf 12 TL 100 112 Td (K-1)' ET"],
    ["under a clip that is no box", "q 90 90 m 190 90 l 90 190 l h W n BT /F 9 Tf 100 100 Td (K-1)Tj ET Q"],
  ])("not a word %s", async (_, body) => {
    expect(await move(body)).toBeNull();
  });
});

const tcad = (...args: string[]) => {
  const r = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli/main.ts"), ...args]);
  const e = JSON.parse(r.stdout.toString());
  if (!e.ok) throw new Error(e.error.message);
  return e.data;
};
/** The middle of a white box, as sheets have it behind their numbers. */
function boxed(sheet: Sheet, [x, y]: [number, number], text: string) {
  const [w, h] = [text.length * 3, 6].map((v) => (v * 48) / 72);
  sheet.ops.push("1 g");
  sheet.poly([[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]], "f");
  sheet.text([x, y], text);
}

test("a whole job: numbers under new holes move on their panel, other words stay and are named", async () => {
  const sheet = new Sheet();
  // Drilled panels above, below them the same without holes: a number and a note where the middle holes go, and a narrow
  // panel whose number reaches over its edges.
  sheet.rect(0, 70.5, 64, 60).rect(64.5, 70.5, 50, 60).rect(115, 70.5, 12, 60).rect(0, 10, 64, 60).rect(64.5, 10, 50, 60).rect(115, 10, 12, 60);
  for (const [x, w] of [[0, 64], [64.5, 50]]) for (const [i, a] of [2, w / 2, w - 2].entries()) for (const b of [73, 100.5, 128]) sheet.dot([x + a, b], 1.2, i === 1 && b === 100.5 ? "0 0 1" : "0 0 0");
  for (const b of [73, 100.5, 128]) sheet.dot([117, b], 1.2, b === 100.5 ? "0 0 1" : "0 0 0").dot([125, b]);
  boxed(sheet, [20, 115], "K-1");
  boxed(sheet, [80, 115], "K-2");
  boxed(sheet, [121, 115], "K-3");
  boxed(sheet, [32, 40], "K-4");
  boxed(sheet, [80, 25], "K-5");
  boxed(sheet, [121, 40], "K-10A");
  sheet.text([89.5, 40], "FIELD CUT");
  sheet.dim(0, 64, 142, `64"`).dim(64.5, 114.5, 142, `50"`).dim(115, 127, 142, `12"`).dim(10, 70, -14, `60"`, true).dim(70.5, 130.5, -14, `60"`, true).dim(10, 70, 146, `60"`, true).dim(70.5, 130.5, 146, `60"`, true);
  sheet.dot([300, 60], 3).text([345, 60], '5/16" SLIDING HOLE').dot([300, 45], 3, "0 0 1").text([345, 45], '7/32" FIXED HOLE').text([200, -40], `SCALE: 1/4" = 1'-0"`);
  const [pdf, file, out, kept] = ["sheet.pdf", "job.tcad", "copy.pdf", "kept.pdf"].map((n) => join(dir, n));
  const original = pdfOf(sheet);
  writeFileSync(pdf, original);
  tcad("new", file, "--units", "architectural");
  expect(tcad("panels.read", file, "--pdf", pdf).panels).toHaveLength(6);
  tcad("holes.copy", file, "--from", '["K-1","K-2","K-3"]', "--to", '["K-4","K-5","K-10A"]');
  const saved = tcad("underlay.export", file, "--out", out);
  expect(saved.moved.map((m: { panel: string }) => m.panel).sort()).toEqual(["K-10A", "K-4"]);
  expect(saved.covered).toEqual([{ text: "FIELD CUT", panel: "K-5" }]);
  const notes = saved.notes.join(" ");
  expect(notes).toContain("The panel numbers K-4 and K-10A stood where a new hole goes.");
  expect(notes).toContain('New holes lie on a word of the PDF that was left in place: "FIELD CUT" on K-5.');

  const [before, after] = [await read(original), await read(new Uint8Array(readFileSync(out)))];
  const others = (s: SheetPage) => texts(s).filter((t) => !/^K-(4|10A) /.test(t));
  expect(others(after)).toEqual(others(before));
  const at = (s: SheetPage, name: string) => s.texts.filter((t) => t.text.trim() === name).map(boxOf);
  const fresh = after.dots.slice(before.dots.length);
  expect(fresh.length).toBeGreaterThan(20);
  for (const name of ["K-4", "K-10A"]) {
    const [b, more] = at(after, name);
    expect(more).toBeUndefined();
    expect([...after.dots].filter((d) => d.c.x > b.minX - d.r && d.c.x < b.maxX + d.r && d.c.y > b.minY - d.r && d.c.y < b.maxY + d.r)).toEqual([]);
  }
  // On a narrow panel only along it.
  expect(at(after, "K-10A")[0].minX).toBeCloseTo(at(before, "K-10A")[0].minX, 2);

  const still = tcad("underlay.export", file, "--out", kept, "--keepLabels", "true");
  expect(still.moved).toBeUndefined();
  expect(still.covered).toHaveLength(3);
  expect(texts(await read(new Uint8Array(readFileSync(kept))))).toEqual(texts(before));

  // Without what the words say none of them can be told to be a panel number.
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const holder = raw.document ?? raw.doc ?? raw;
  expect(readUnderlay(holder.underlay)!.wordTexts).toContain("K-4");
  expect(readUnderlay({ ...holder.underlay, wordTexts: [1] })!.wordTexts).toBeUndefined();
  delete holder.underlay.wordTexts;
  const old = join(dir, "old.tcad");
  writeFileSync(old, JSON.stringify(raw));
  const none = tcad("underlay.export", old, "--pdf", pdf, "--out", kept);
  expect(none.moved).toBeUndefined();
  expect(none.notes.join(" ")).toContain("a word on K-4");
}, 20_000);
