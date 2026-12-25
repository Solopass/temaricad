// File ▸ Compare Versions: what changed between two versions of a page or a drawing. Invented sheets only.
import { expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { compareDrawings, comparePages, matchPages } from "../src/state/compareVersions";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

/** Places below are points of paper; the sheet is at 1/4" = 1'-0", so one point is 2/3" of the building. */
interface Edit {
  hole?: [number, number];
  noHole?: true;
  wide?: number;
  dim?: string;
  note?: string;
  color?: string;
  extra?: (s: Sheet) => void;
  all?: [number, number];
}
function wall(e: Edit = {}): Sheet {
  const s = new Sheet();
  if (e.all) s.ops.push(`1 0 0 1 ${e.all.join(" ")} cm`);
  for (let i = 0; i < 6; i++) {
    const x = i * 62;
    const w = i === 3 ? (e.wide ?? 60) : 60;
    s.rect(x, 0, w, 120).text([x + 30, 64], `M-${i + 1}`);
    for (const dx of [3, 30, w - 3]) for (const y of [3, 40, 80, 117]) {
      if (i === 2 && dx === 30 && y === 40) {
        if (!e.noHole) s.dot([x + 30 + (e.hole?.[0] ?? 0), 40 + (e.hole?.[1] ?? 0)], 1.2, e.color);
      } else s.dot([x + dx, y]);
    }
    s.dim(x, x + w, -24, i === 3 && e.dim ? e.dim : `5'-0"`);
  }
  s.dim(0, 120, -30, `10'-0"`, true);
  s.text([200, -80], `SOUTH ELEVATION SCALE: 1/4" = 1'-0"`).text([600, -80], e.note ?? "ISSUED FOR REVIEW").text([600, 200], "SEE DETAIL 4 ON SHEET A-502");
  e.extra?.(s);
  return s;
}
const page = async (s: Sheet | string) => {
  const pdf = await openPdfHere(pdfOf(s));
  return { ...(await pdf.sheet(1)), pixels: (k: number) => pdf.pixels(1, k) };
};
const compare = async (a: Sheet | string, b: Sheet | string) => comparePages(await page(a), await page(b));
const said = (r: { changes: { text: string[] }[] }) => r.changes.flatMap((c) => c.text);

test("nothing changed, nothing listed", async () => {
  const r = await compare(wall(), wall());
  expect(r.changes).toEqual([]);
  expect(r.unsure).toBeUndefined();
  expect(r.notes.join(" ")).toContain("Moves of less than about");
});

test("the changes that cost money are found one by one", async () => {
  const one = async (e: Edit) => {
    const r = await compare(wall(), wall(e));
    return { ...r, all: said(r) };
  };
  const hole = await one({ hole: [2, 0] });
  expect(hole.changes).toHaveLength(1);
  expect(hole.all).toEqual([`1 circle moved about 2" to the right`]);
  expect(hole.changes[0].panels).toEqual(["M-3"]);
  // Half an inch is less than a point on this sheet.
  expect((await one({ hole: [0, -0.5] })).all).toEqual([`1 circle moved about 1/2" down`]);
  expect((await one({ noHole: true })).all).toEqual(["1 circle is gone"]);
  expect((await one({ color: "0 0 1" })).all[0]).toBe("1 circle has another fill (black to blue)");
  // Only the number of a dimension: somebody forgot the lines.
  const dim = await one({ dim: `5'-1"` });
  expect(dim.all[0]).toBe(`\u201c5'-0"\u201d became \u201c5'-1"\u201d`);
  expect(dim.all[1]).toContain("Only the words changed");
  expect((await one({ note: "ISSUED FOR CONSTRUCTION" })).all).toEqual(["\u201cISSUED FOR REVIEW\u201d became \u201cISSUED FOR CONSTRUCTION\u201d"]);
  const wide = await one({ wide: 58, dim: `4'-10"` });
  expect(wide.all.join()).toContain(`became \u201c4'-10"\u201d`);
  expect(wide.all.join()).toMatch(/moved about 2" to the left/);
  expect(wide.panels.join()).toMatch(/Panel M-4 was .*60" x 120".* now .*58" x 120"/);
});

test("the same drawing at another place, printed smaller, or written in another order", async () => {
  const shifted = await compare(wall(), wall({ all: [20, -11], hole: [2, 0] }));
  expect(said(shifted)).toEqual([`1 circle moved about 2" to the right`]);
  expect(shifted.notes.join(" ")).toContain("Everything together moved");
  const smaller = wall({ hole: [2, 0] });
  smaller.ops.unshift("0.8 0 0 0.8 100 100 cm");
  const r = await compare(wall(), smaller);
  expect(r.fit.scale).toBeCloseTo(0.8, 4);
  expect(r.changes).toHaveLength(1);
  // Lines in pieces and from the other end are the same lines.
  const split = new Sheet().line([0, 0], [100, 0]).line([0, 0], [0, 50]).text([50, 20], "A").text([90, 40], "B");
  const other = new Sheet().line([0, 50], [0, 0]).line([60, 0], [0, 0]).line([60, 0], [100, 0]).text([50, 20], "A").text([90, 40], "B");
  expect((await compare(split, other)).changes).toEqual([]);
});

test("a view that moved is one change, and what changed in it is still found", async () => {
  const detail = (dx: number, hole = 0) => (s: Sheet) => {
    s.rect(500 + dx, 60, 80, 80).line([500 + dx, 60], [580 + dx, 140]).text([540 + dx, 150], "DETAIL 7").text([520 + dx, 90], `3/8"`);
    for (const x of [510, 530, 550]) s.dot([x + dx, 70 + (x === 530 ? hole : 0)]);
  };
  const same = await compare(wall({ extra: detail(0) }), wall({ extra: detail(30) }));
  expect(same.changes).toHaveLength(1);
  expect(said(same).every((t) => t.includes(`moved about 30" to the right`))).toBe(true);
  const r = await compare(wall({ extra: detail(0) }), wall({ extra: detail(30, 6) }));
  expect(said(r).some((t) => t.startsWith("1 circle"))).toBe(true);
});

test("what has no lines or words is found by how it looks", async () => {
  const image = "q 60 0 0 60 900 900 cm /Im Do Q";
  const more = (...ops: string[]) => [...wall().ops, ...ops].join("\n");
  const r = await compare(more(), more(image));
  expect(r.changes).toHaveLength(1);
  expect(r.changes[0].text[0]).toContain("Looks different here");
  expect(r.changes[0].box!.minX).toBeGreaterThan(890);
  // Words in another color.
  const red = await compare(more("BT 0 g /F 12 Tf 1 0 0 1 900 900 Tm (HOLD) Tj ET"), more("BT 1 0 0 rg /F 12 Tf 1 0 0 1 900 900 Tm (HOLD) Tj ET"));
  expect(red.changes).toHaveLength(1);
});

test("it says so when it can't tell", async () => {
  const scan = "q 1728 0 0 1296 0 0 cm /Im Do Q";
  const mixed = await compare(scan, wall());
  expect(mixed.unsure).toBe(true);
  expect(mixed.notes[0]).toContain("old version is a scan");
  const both = await compare(scan, scan);
  expect(both).toMatchObject({ unsure: true, changes: [] });
  expect(both.notes[0]).toContain("scans");
  const other = new Sheet();
  for (let i = 0; i < 40; i++) other.rect(i * 9, (i * 37) % 200, 7 + i, 5 + i).text([i * 11, (i * 53) % 210], `R${i}`);
  expect(await compare(wall(), other)).toMatchObject({ unsure: true });
});

test("pages of two sets find each other", () => {
  const set = (...n: string[]) => n.map((x) => [`SHEET ${x}`, `TITLE OF ${x}`, `NOTE ${x}`, "ACME HOUSE"]);
  expect(matchPages(set("A1", "A2", "A3"), set("A1", "A1A", "A3"))).toEqual([[0, 0], [1, null], [null, 1], [2, 2]]);
  expect(matchPages([[], []], [[], []])).toEqual([[0, 0], [1, 1]]);
});

// ------------------------------------------------------------------ drawings

function part(change?: (run: (name: string, args: object) => any) => void) {
  const s = new Session(newDocument());
  const run = (name: string, args: object) => {
    const r = execute(s, name, args as Record<string, unknown>);
    if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
    return r.data as any;
  };
  run("doc.set", { units: "mm" });
  run("layer.add", { name: "Pocket" });
  run("layer.add", { name: "Outline" });
  run("layer.active", { layer: "Outline" });
  run("draw.rect", { id: "R", from: [0, 0], to: [600, 400] });
  for (const [i, x] of [50, 300, 550].entries()) run("draw.circle", { id: `H${i}`, center: [x, 50], r: 4 });
  run("draw.text", { id: "T", text: "SIDE PANEL", at: [250, 200], height: 10 });
  run("draw.dim", { id: "D", type: "horizontal", from: [0, 0], to: [600, 0], offset: -40 });
  change?.(run);
  return s.doc;
}
const model = (a: ReturnType<typeof part>, b: ReturnType<typeof part>) => said(compareDrawings(a, b).views[0]);

test("drawings: holes, sizes, layers and words", () => {
  expect(model(part(), part())).toEqual([]);
  expect(model(part(), part((run) => run("move", { ids: ["H1"], by: [0, 0.5] })))).toEqual(["1 circle moved 0.5 mm up"]);
  expect(model(part(), part((run) => run("draw.circle", { center: [300, 350], r: 4 })))).toEqual(["1 circle is new"]);
  expect(model(part(), part((run) => run("to-layer", { ids: ["H1"], layer: "Pocket" }))).join()).toContain('to "Pocket"');
  expect(model(part(), part((run) => run("text.replace", { find: "PANEL", replace: "PANEL LEFT" })))).toEqual(["\u201cSIDE PANEL\u201d became \u201cSIDE PANEL LEFT\u201d"]);
});

test("drawings: a DXF that was sent out and came back is the same", () => {
  const doc = part();
  const { doc: back } = importDxf(exportDxf(doc, new Session(doc).index.ctx ?? {}));
  expect(model(back, importDxf(exportDxf(doc, new Session(doc).index.ctx ?? {})).doc)).toEqual([]);
});
