// Small things a shop drawing needs: big paper, packed PDFs, painted symbols, wide dotted areas, checking big drawings.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { buildDisplayList } from "../src/io/plot";
import { hatchRings, patternById } from "../src/kernel/hatch";
import { newDocument } from "../src/state/useDocumentStore";
import { pdfText } from "./pdf";

const start = () => {
  const s = new Session(newDocument());
  const run = (command: string, args: Record<string, unknown> = {}) => {
    const r = execute(s, command, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  return { s, run };
};
const box = (x: number, y: number, w: number, h: number) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

test("ARCH D is 24 x 36 inches in the PDF", () => {
  const { run } = start();
  run("draw.line", { from: [0, 0], to: [10, 10] });
  expect(pdfText(atob(run("export.pdf", { paper: "archD", landscape: true }).base64))).toContain("/MediaBox [0 0 2592 1728]");
});

test("a packed PDF says the same as a plain one and its table of contents is right", () => {
  const { run } = start();
  for (let i = 0; i < 300; i++) run("draw.line", { from: [i, 0], to: [i * 1.37, 100] });
  const [plain, packed] = [false, true].map((compress) => atob(run("export.pdf", { compress }).base64));
  expect(packed.length).toBeLessThan(plain.length / 2);
  const page = (t: string) => /\nstream\n([\s\S]*?)\nendstream/.exec(t)![1];
  expect(page(pdfText(packed))).toBe(page(plain));
  const at = +/startxref\n(\d+)/.exec(packed)![1];
  expect(packed.slice(at, at + 4)).toBe("xref");
  [...packed.slice(at).matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, i) => expect(packed.slice(+m[1]).startsWith(`${i + 1} 0 obj`)).toBe(true));
});

test("inside a symbol a filled shape hides the lines drawn before it", () => {
  const { s, run } = start();
  const ids = [
    run("draw.polyline", { points: box(0, 0, 10, 10), closed: true, style: { fill: "solid", fillColor: "#ff0000" } }),
    run("draw.polyline", { points: box(5, 5, 10, 10), closed: true, style: { fill: "solid", fillColor: "#00ff00" } }),
  ].flatMap((r) => r.created ?? [r.id]);
  const order = () => buildDisplayList(s.doc, s.index.ctx!, 0.1).marks.map((m) => (m.t === "fill" ? m.color : m.t)).filter((x, i, a) => x !== a[i - 1]);
  const flat = order();
  expect(flat).toEqual(["#ff0000", "stroke", "#00ff00", "stroke"]);
  run("symbol.make", { ids, name: "Part" });
  expect(s.doc.entities.map((e) => e.kind)).toEqual(["symbol"]);
  expect(order()).toEqual(flat);
});

test("a wide dotted area keeps its dots", () => {
  const r = hatchRings([box(0, 0, 500, 400).map(([x, y]) => ({ x, y }))], patternById("sand")!, 1)!;
  expect(r.dense).toBe(false);
  expect(r.dots.length).toBeGreaterThan(20000);
});

test("check reads a drawing of thousands of objects, quickly", () => {
  const { s, run } = start();
  run("draw.text", { text: "AAAA", at: [0, 0] });
  run("draw.text", { text: "BBBB", at: [1, 0] });
  const line = { kind: "line" as const, layerId: s.doc.layers[0].id };
  s.doc.entities = [...s.doc.entities, ...Array.from({ length: 12000 }, (_, i) => ({ ...line, id: `n${i}`, a: { x: (i % 120) * 50, y: 500 + Math.floor(i / 120) * 50 }, b: { x: (i % 120) * 50 + 20, y: 510 + Math.floor(i / 120) * 50 } }))];
  const t = performance.now();
  const r = run("check");
  expect(performance.now() - t).toBeLessThan(3000);
  expect(r.skipped).toBeUndefined();
  expect(r.problems.map((p: any) => p.type)).toEqual(["text-overlap"]);
});
