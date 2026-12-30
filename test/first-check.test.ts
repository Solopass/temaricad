// Arrange ▸ First Check of a PDF and `tcad firstcheck`: what is found on invented sheets, and what is left alone.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { readCutPage } from "../src/state/cutList";
import { type FindingKind, USUAL_QUESTIONS, firstCheck, questionsText, readAsk } from "../src/state/firstCheck";
import { firstCheckPdf } from "../src/state/firstCheckFiles";
import { GRAY, OAK, cutSheet } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

const pagesOf = async (bytes: Uint8Array) => {
  const pdf = await openPdfHere(bytes.slice());
  const out = [];
  for (let k = 1; k <= pdf.pages; k++) out.push(await readCutPage(pdf, k));
  return out;
};
const check = async (sheets: (Sheet | string)[], asked = "") => firstCheck(await pagesOf(pdfOf(...sheets)), asked);
const of = (r: Awaited<ReturnType<typeof check>>, kind: FindingKind) => r.findings.filter((f) => f.kind === kind);
/** The number in the title block, at the lower right of the paper. */
const named = (s: Sheet, name: string) => s.text([((1640 - 144) * s.scale) / 72, ((60 - 144) * s.scale) / 72], name, 24);
/** A bubble that points to a detail on another sheet. */
const bubble = (s: Sheet, x: number, y: number, detail: string, sheet: string) => {
  const u = s.scale / 72;
  const r = 14 * u;
  s.poly(Array.from({ length: 32 }, (_, i) => [x + r * Math.cos((i * Math.PI) / 16), y + r * Math.sin((i * Math.PI) / 16)]));
  return s.line([x - r, y], [x + r, y]).text([x, y + 6 * u], detail, 7).text([x, y - 6 * u], sheet, 7);
};

test("a sheet that is in order gives no findings", async () => {
  const r = await check([named(cutSheet(), "E-1")], 'Oak panels 48" x 24" and 30 x 24');
  expect(r.findings).toEqual([]);
  expect(r.pages).toMatchObject([{ page: 1, sheet: "E-1", named: [48], scale: 48 }]);
  expect(questionsText(r.findings, "wall.pdf")).toBe("");
});

test("sheets printed smaller than they say, and unlike each other", async () => {
  const r = await check([named(cutSheet(50), "E-1"), named(cutSheet(50.5), "E-2")]);
  const [small, unlike] = of(r, "scale");
  expect(small.text).toStartWith("All sheets are printed 4% to 5% smaller than the scale on them says.");
  expect(small.ask).toBeUndefined();
  expect(unlike.text).toContain("E-1 1:50; E-2 1:50.5");
  expect(unlike.text).toContain('192" is off by 1 7/8"');
});

test("the scale is asked for only where nothing on the sheet tells it", async () => {
  const bare = new Sheet().rect(0, 0, 48, 24).rect(60, 0, 48, 24).rect(0, 30, 48, 24).rect(60, 30, 48, 24).rect(0, 60, 48, 24).rect(60, 60, 48, 24);
  for (const [i, t] of ['11"', '47"', '93"'].entries()) bare.text([600, i * 40], t);
  bare.text([200, -20], "WALL A").text([200, -40], "SEE NOTES");
  const r = await check([named(bare, "E-7"), named(new Sheet().text([300, 300], "COVER SHEET", 20), "A-0")]);
  expect(of(r, "scale").map((f) => f.ask)).toEqual(["What is the scale of sheet E-7? One size that is certainly right on it is enough."]);
});

test("sizes and numbers of the instructions that are on no sheet", async () => {
  const r = await check([named(cutSheet().text([20, 200], "M-12"), "E-1")], 'M-12, M-13 and M-400: panels 48" x 22 1/2", holes 3/16"');
  const asked = of(r, "asked");
  expect(asked.map((f) => f.text.split(".")[0])).toEqual(["M-13 is in the instructions but on none of the sheets", "M-400 is in the instructions but on none of the sheets", 'No panel of 48" x 22 1/2" is drawn on the sheets']);
  expect(asked[0].ask).toContain("Do you mean M-12");
  expect(asked[2].text).toContain('48" x 24" (12 on E-1)');
  expect(asked[2].places[0]).toMatchObject({ page: 1 });
});

test("instructions are read as people write them", () => {
  expect(readAsk('10 pcs 70 1/2" x 21 1/4", 4\' x 2\'-6", sheet E-4 and m-31B', "in")).toEqual({ pairs: [[70.5 * 25.4, 21.25 * 25.4], [48 * 25.4, 30 * 25.4]].map((p) => p.map((v) => expect.closeTo(v, 3))) as never, sizes: [], marks: ["E-4", "M-31B"] });
  expect(readAsk("planks 7 1/4 by 71 3/8 inches, 1/2\" gap", "in")).toMatchObject({ pairs: [[expect.closeTo(71.375 * 25.4, 3), expect.closeTo(7.25 * 25.4, 3)]], sizes: [expect.closeTo(12.7, 3)] });
  expect(readAsk("Panels 1200 x 600 mm, 20 of them, by Friday 12/20", "mm")).toEqual({ pairs: [[1200, 600]], sizes: [], marks: [] });
});

test("the color key: two types alike, and one that it leaves out", async () => {
  const s = named(cutSheet(), "E-1");
  const label = (x: number, y: number, t: string) => s.text([x + (t.length * 0.3 * 7 * 48) / 72, y], t);
  for (const [i, [rgb, name]] of ([["0.2 0.5 0.6", "METAL M1: BLUE"], ["0.7 0.72 0.7", "METAL M5: SAND"], ["0.7 0.72 0.7", "METAL M6: STONE"]] as const).entries()) {
    s.board(700, 300 - i * 20, 20, 12, rgb);
    label(726, 306 - i * 20, name);
  }
  s.text([300, 200], "METAL M2 TYP.").text([400, 200], "METAL M5 TYP.").text([500, 200], "M3");
  const r = of(await check([s]), "color-key");
  expect(r.map((f) => f.ask)).toEqual(['The color key shows "METAL M5: SAND" and "METAL M6: STONE" in the same color. Which walls get which?', "M2 is used on E-1, but it isn't in the color key. What type and color is it?"]);
});

test("a size written differently than it is drawn is asked about, one that says it isn't exact is not", async () => {
  const s = named(cutSheet(), "E-1");
  s.board(300, 0, 92, 40, GRAY).dim(300, 392, -14, '90"').board(420, 0, 60, 40, GRAY).dim(420, 480, -14, '62"+/-');
  const r = of(await check([s]), "size-differs");
  expect(r.map((f) => f.text)).toEqual(['E-1: 90" is written, but it is drawn about 92" wide.']);
});

test("a size along a slope is checked against what is drawn as well", async () => {
  // A panel 92" along a slope of 1 in 5, with the dimension turned as it is.
  const wall = async (text: string) => {
    const s = named(cutSheet(), "E-1");
    const [a, b] = [[300, 0], [300 + 92 / Math.hypot(1, 0.2), (92 * 0.2) / Math.hypot(1, 0.2)]] as [number, number][];
    s.poly([a, b, [b[0], b[1] + 40], [a[0], a[1] + 40]]).slopeDim(a, b, -14, text);
    return of(await check([s]), "size-differs");
  };
  expect(await wall('92"')).toEqual([]);
  const r = await wall('90"');
  expect(r.map((f) => f.text)).toEqual(['E-1: 90" is written, but it is drawn about 92" along the slope.']);
  expect(r[0].places).toHaveLength(1);
});

test("one number on panels of different sizes", async () => {
  const s = named(new Sheet(), "E-1").text([200, -40], `SCALE: 1/4" = 1'-0"`);
  for (let i = 0; i < 12; i++) s.rect(i * 40.5, 0, 40, 30).text([i * 40.5 + 20, 15], `M-${i === 11 ? 3 : i + 1}`).dim(i * 40.5, i * 40.5 + 40, -14, '40"');
  expect(of(await check([s]), "same-number")).toEqual([]);
  s.rect(0, 60, 80, 30).text([40, 75], "M-5").dim(0, 80, 100, '80"');
  const [f, ...rest] = of(await check([s]), "same-number");
  expect(rest).toEqual([]);
  expect(f.text).toContain("M-5 is on 2 panels of different sizes");
  expect(f.places).toHaveLength(2);
});

/** Five panels in a row, 60" high, with six holes each; `odd` changes some. The lower middle hole is the fixed one, unless none is told. */
function drilledSheet(odd: Record<string, { written?: string; free?: true; near?: true; bare?: true }>) {
  const s = new Sheet();
  ["V-1", "V-2", "V-3", "V-4", "V-5"].forEach((name, i) => {
    const [x, o] = [i * 42, odd[name] ?? {}];
    s.rect(x, 0, 40, 60).text([x + 20, 34], name).dim(x, x + 40, 72, o.written ?? `40"`);
    if (o.bare) return;
    for (const [c, X] of [x + (o.near ? 0.4 : 2), x + 20, x + 38].entries()) for (const Y of [2.5, 57.5]) s.dot([X, Y], 1.2, c === 1 && Y < 30 && !o.free ? "0 0 1" : "0 0 0");
  });
  s.dim(0, 60, -14, `5'-0"`, true).dot([300, 60], 3).text([345, 60], '5/16" SLIDING HOLE').dot([300, 45], 3, "0 0 1").text([345, 45], '7/32" FIXED HOLE');
  return named(s.text([200, -40], `SCALE: 1/4" = 1'-0"`), "E-1");
}

test("a small sheet with numbered panels: a size far from the drawn one, a missing fixed hole, a hole at the edge", async () => {
  const r = await check([drilledSheet({ "V-2": { written: `48"` }, "V-3": { free: true }, "V-4": { near: true }, "V-5": { bare: true } })]);
  expect(r.findings.map((f) => f.text)).toEqual([
    `E-1: V-2 is written 48" wide, but drawn 40" wide.`,
    "E-1: V-3 has holes but no fixed one. Every panel needs one that holds it in place.",
    `E-1: a hole on V-4 is too near the edge, 3/8" to the middle of the hole. Trespa asks for 13/16" at least.`,
  ]);
  expect(r.findings.every((f) => f.ask && f.places.length === 1)).toBe(true);
  expect((await check([drilledSheet({})])).findings).toEqual([]);
  // Where most panels have no fixed hole, the sheet leaves them out on purpose or tells them in another way.
  expect((await check([drilledSheet({ "V-1": { free: true }, "V-2": { free: true }, "V-3": { free: true } })])).findings).toEqual([]);
});

test("details on sheets that are not in the PDF", async () => {
  const s = named(cutSheet(), "E-1");
  for (const [i, d] of ["D-1", "D-2", "D-3", "D-9", "S-4", "E-1"].entries()) bubble(s, 300 + i * 40, 200, String(i + 1), d);
  const [f] = of(await check([s]), "missing-sheets");
  expect(f.ask).toBe("The sheets point to details on sheets I don't have: D-1 to D-9 and S-4. Can you send them?");
  // Some pages alone don't tell what the PDF lacks.
  expect(of(firstCheck(await pagesOf(pdfOf(s)), "", 4), "missing-sheets")).toEqual([]);
});

/** A bay of panels that all differ. */
const bay = (s: Sheet, x: number, change = 0) => {
  let at = x;
  for (const [i, w] of [30, 34, 39, 45, 52, 60, 69].entries()) {
    s.board(at, 200, w + change, 40, GRAY).text([at + w / 2, 260 + i], `BAY ${i}`);
    at += w + change + 0.5;
  }
  return s;
};
test("the same part on two sheets, but not one that only looks alike", async () => {
  const [f, ...rest] = of(await check([named(bay(cutSheet(), 300), "E-1"), named(bay(new Sheet().text([200, -40], `SCALE: 1/4" = 1'-0"`).dim(0, 48, -14, '48"').dim(60, 160, -14, '100"').dim(200, 250, -14, '50"').dim(300, 340, -14, '40"'), 20), "E-2")]), "same-area");
  expect(rest).toEqual([]);
  expect(f.text).toStartWith("E-1 and E-2 both show the same part of the wall (7 outlines are alike)");
  expect(f.places.map((p) => p.page)).toEqual([1, 2]);
  expect(of(await check([named(bay(cutSheet(), 300), "E-1"), named(bay(cutSheet(), 300, 3), "E-2")]), "same-area")).toEqual([]);
});

test("an older layout under the new one and outlines drawn twice; boards behind a window are neither", async () => {
  const boards = (s: Sheet, x: number, h: number, count: number) => {
    for (let i = 0; i < count; i++) s.board(x, i * h, 48, h, OAK).board(x + 48.5, i * h, 48, h, OAK);
    return s;
  };
  const s = boards(boards(named(cutSheet(), "E-1"), 300, 8, 6), 300, 6, 8);
  boards(boards(s, 500, 8, 6), 500, 8, 6);
  const r = await check([s]);
  expect(of(r, "old-layout").map((f) => f.places.length)).toEqual([1]);
  expect(of(r, "drawn-twice").map((f) => f.text)).toEqual(["E-1: 12 outlines are drawn twice in the same place. Count them once."]);
  const window = boards(named(cutSheet(), "E-1"), 300, 8, 6).board(330, 12, 36, 60, "1 1 1");
  expect(of(await check([window]), "old-layout")).toEqual([]);
});

test("scans, pages without text, and match lines are told", async () => {
  const lines = Array.from({ length: 220 }, (_, i) => `${i * 5} 10 m ${i * 5} 200 l S`).join("\n");
  const r = await check(["q 1728 0 0 1296 0 0 cm /Im Do Q", lines, named(cutSheet().text([250, 60], "MATCH LINE"), "E-3")]);
  expect(r.findings.map((f) => [f.kind, !!f.ask])).toEqual([["scan", true], ["no-text", false], ["match-line", false]]);
  expect(questionsText(r.findings, "set.pdf")).toBe("One question about set.pdf before I start:\n\nPage 1 is a scan. Do you have the PDF that came straight from the drawing program?\n");
});

test("the marked PDF has the numbers, and tcad gives findings and the message", async () => {
  const dir = mkdtempSync(join(tmpdir(), "first-check-"));
  try {
    const bytes = pdfOf(named(cutSheet(50), "E-1"));
    const file = join(dir, "wall.pdf");
    const out = join(dir, "checked.pdf");
    writeFileSync(file, bytes);
    const tcad = (...args: string[]) => { const r = run(["firstcheck", ...args]); return { code: r.code, ...JSON.parse(r.stdout) }; };
    const r = tcad(file, "--asked", 'M-9, panels 48" x 25"', "--usual", "--out", out);
    expect(r.code).toBe(0);
    expect(r.data.findings.map((f: { kind: string }) => f.kind)).toEqual(["asked", "asked", "scale"]);
    expect(r.data.pages).toEqual([{ page: 1, sheet: "E-1", scaleWritten: [48], scaleTrue: expect.closeTo(50, 0), sizes: expect.any(Number) }]);
    expect(r.data.message).toStartWith("A few questions about wall.pdf before I start:\n\n1. You mention M-9");
    expect(r.data.message).toContain(`5. ${USUAL_QUESTIONS[2]}`);
    const made = new Uint8Array(readFileSync(out));
    expect(Buffer.from(made.slice(0, bytes.length)).equals(Buffer.from(bytes))).toBe(true);
    const texts = (await (await openPdfHere(made)).sheet(1)).sheet.texts.map((t) => t.text);
    expect(texts).toContain("2");
    expect(texts).toContain("3");
    expect(firstCheckPdf(bytes, []).pdf).toBe(bytes);
    expect(tcad(file, "--out", file)).toMatchObject({ code: 2, ok: false });
    expect(tcad(file, "--color", "oak").code).toBe(2);
    expect(tcad(file, "--pages", "3")).toMatchObject({ code: 3, error: { message: "There is no page 3: the PDF has 1." } });
    expect(tcad(join(dir, "none.pdf")).code).toBe(3);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
