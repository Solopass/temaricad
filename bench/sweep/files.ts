// Files going out and in: DXF (and back), SVG, PDF, PNG, Excel, cutting files, .tcad files and `tcad` runs
// on a file. Damaged files must be refused in plain words, not crash or be half opened.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { Resvg } from "@resvg/resvg-js";
import { unzipSync, strFromU8 } from "fflate";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { execute } from "../../src/api/commands/index";
import "../../src/api/commands/png";
import { Session, newDocument } from "../../src/api/session";
import { run } from "../../src/cli/run";
import { parseDocument, serializeDocument } from "../../src/io/nativeJson";
import { entityAreaAndPerimeter } from "../../src/kernel/regionOps";
import type { CadDocument } from "../../src/kernel/types";
import { fresh } from "./commands";
import { report, skip, store, type Sure } from "./world";

const FIXTURES = ["shapes", "sheet", "walls", "symbols", "panels", "drawings", "solids"];
const ODD = 'A <&> "B" \'C\' Ø ü 中';

/** Says which step runs, so that one that never ends or kills the process is named. */
function step(tool: string, what: string): boolean {
  if (skip.has(`${tool} ${what}`)) return false;
  console.log(`RUN ${tool} ${what}`);
  return true;
}
const fail = (tool: string, what: unknown, got: string, expected: string, sure: Sure = "medium") => report(tool, what, got, expected, sure);

function x(s: Session, name: string, args: Record<string, unknown> = {}): any {
  const r = execute(s, name, args);
  if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
  return r.data;
}
const opened = (name: string) => {
  fresh(name);
  return new Session(structuredClone(store().doc));
};

/** A drawing with awkward names and words in every place that holds text. */
function odd(): Session {
  const s = opened("sheet");
  x(s, "layer.add", { name: 'Odd <&> "layer"', color: "#ff0000" });
  x(s, "draw.text", { text: ODD, at: [0, 2000], height: 50 });
  x(s, "draw.text", { text: "first line\nsecond line", at: [0, 2400], height: 50 });
  x(s, "sheet.text", { layout: "S1", text: ODD, at: [20, 100] });
  x(s, "doc.titleBlock", { title: ODD, drawnBy: ODD });
  return s;
}

async function each(tool: string, what: unknown, body: () => unknown) {
  try {
    await body();
  } catch (e) {
    fail(tool, what, `failed: ${(e as Error).message.slice(0, 200)}`, "it works", "high");
  }
}

// ---------------------------------------------------------------- DXF

interface Summary {
  kinds: Record<string, number>;
  texts: string[];
  layers: string[];
  layouts: string[];
  box: number[] | null;
}

function summary(s: Session): Summary {
  const d = s.doc;
  const kinds: Record<string, number> = {};
  for (const e of d.entities) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
  const b = execute(s, "bbox", {});
  const box = b.ok ? Object.values((b.data as any).bbox ?? b.data ?? {}).filter((v): v is number => typeof v === "number").slice(0, 4) : null;
  return {
    kinds,
    texts: d.entities.flatMap((e) => (e.kind === "text" ? [e.text] : [])).sort(),
    layers: d.layers.map((l) => l.name).sort(),
    layouts: (d.layouts ?? []).map((l) => l.name).sort(),
    box,
  };
}

const words = (list: string[]) => list.join("\n").split(/\s+/).filter(Boolean);
const near = (a: number[] | null, b: number[] | null) => !!a === !!b && (!a || a.every((v, i) => Math.abs(v - b![i]) <= Math.max(1, Math.abs(v) * 0.005)));

function throughDxf(s: Session, units: string) {
  const back = new Session(newDocument());
  x(back, "doc.set", { units });
  x(back, "import.dxf", { text: x(s, "export.dxf").content });
  return back;
}

async function dxf() {
  for (const name of [...FIXTURES, "odd words"]) {
    const tool = "files:dxf";
    const what = { drawing: name, steps: "export.dxf, then import.dxf into an empty drawing" };
    if (!step(tool, name)) continue;
    await each(tool, what, () => {
      const s = name === "odd words" ? odd() : opened(name);
      const units = s.doc.units;
      const a = summary(s);
      const one = throughDxf(s, units);
      const b = summary(one);
      const have = new Set(words(b.texts));
      const lost = [...new Set(words(a.texts))].filter((w) => !have.has(w));
      if (lost.length) fail(tool, what, `words lost: ${lost.slice(0, 8).join(" ")}`, "all text comes back", "high");
      const used = new Set(s.doc.entities.map((e) => s.doc.layers.find((l) => l.id === e.layerId)?.name));
      const gone = a.layers.filter((l) => used.has(l) && !b.layers.includes(l));
      if (gone.length) fail(tool, what, `layers lost: ${gone.join(", ")}`, "the same layers");
      for (const l of s.doc.layers) {
        const other = one.doc.layers.find((m) => m.name === l.name);
        if (other && used.has(l.name) && (other.visible !== l.visible || other.locked !== l.locked)) fail(tool, what, `layer ${l.name} comes back ${other.visible ? "visible" : "hidden"}, ${other.locked ? "locked" : "unlocked"}`, "as it was");
      }
      if (a.layouts.join() !== b.layouts.join()) fail(tool, what, `sheets [${a.layouts}] became [${b.layouts}]`, "the same sheets");
      if (a.box && !near(a.box, b.box)) fail(tool, what, `the drawing's box [${a.box.map(Math.round)}] became [${b.box?.map(Math.round)}]`, "the same size and place");
      if (units !== one.doc.units) fail(tool, what, `units ${units} became ${one.doc.units}`, "the same units", "low");
      // A second trip must change nothing more.
      const c = summary(throughDxf(one, units));
      if (JSON.stringify(b.kinds) !== JSON.stringify(c.kinds)) fail(tool, what, `a second trip changes the objects: ${JSON.stringify(b.kinds)} became ${JSON.stringify(c.kinds)}`, "the same objects");
      if (b.texts.join("\n") !== c.texts.join("\n")) fail(tool, what, `a second trip changes text: ${JSON.stringify(b.texts.filter((t) => !c.texts.includes(t))[0])} became ${JSON.stringify(c.texts.filter((t) => !b.texts.includes(t))[0])}`, "the same text");
      if (!near(b.box, c.box)) fail(tool, what, "a second trip moves or resizes the drawing", "the same box");
    });
  }
}

// ---------------------------------------------------------------- pictures and documents

async function inked(png: Uint8Array): Promise<{ w: number; h: number; blank: boolean }> {
  const img = await loadImage(Buffer.from(png));
  const c = createCanvas(img.width, img.height);
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, img.width, img.height).data;
  let blank = true;
  for (let i = 4; i < d.length && blank; i += 4) if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2] || d[i + 3] !== d[3]) blank = false;
  return { w: img.width, h: img.height, blank };
}

const notNumbers = (text: string) => /="[^"]*(NaN|Infinity|undefined)/.exec(text)?.[0];

async function pdfText(bytes: Buffer) {
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  let text = "";
  for (let p = 1; p <= doc.numPages; p++) text += (await (await doc.getPage(p)).getTextContent()).items.map((i: any) => i.str).join(" ") + " ";
  return { pages: doc.numPages, text };
}

async function pictures() {
  for (const name of [...FIXTURES, "odd words"]) {
    const s = () => (name === "odd words" ? odd() : opened(name));
    const sheets = () => (s().doc.layouts ?? []).map((l) => l.name);
    const targets = [undefined, ...sheets()].slice(0, 3);
    for (const layout of targets) {
      const args = layout ? { layout } : {};
      const what = { drawing: name, ...args };
      if (step("files:svg", JSON.stringify(what)))
        await each("files:svg", what, async () => {
          const svg = x(s(), "export.svg", args).content as string;
          const bad = notNumbers(svg);
          if (bad) fail("files:svg", what, `the SVG holds ${bad}`, "only numbers", "high");
          const png = new Resvg(svg, { fitTo: { mode: "width", value: 400 } }).render().asPng();
          if ((await inked(png)).blank) fail("files:svg", what, "the SVG shows nothing", "the drawing");
        });
      if (step("files:png", JSON.stringify(what)))
        await each("files:png", what, async () => {
          const r = await inked(Buffer.from(x(s(), "export.png", { ...args, width: 640 }).base64, "base64"));
          if (r.w !== 640) fail("files:png", what, `asked 640 wide, got ${r.w}`, "640");
          if (r.blank) fail("files:png", what, "the picture is one colour", "the drawing");
        });
      if (step("files:pdf", JSON.stringify(what)))
        await each("files:pdf", what, async () => {
          const bytes = Buffer.from(x(s(), "export.pdf", args).base64, "base64");
          const raw = bytes.toString("latin1");
          if (!raw.startsWith("%PDF") || !raw.trimEnd().endsWith("%%EOF")) fail("files:pdf", what, "not a whole PDF", "%PDF … %%EOF", "high");
          const start = Number(/startxref\s+(\d+)/.exec(raw)?.[1]);
          if (!raw.startsWith("xref", start)) fail("files:pdf", what, "startxref does not point at the table", "a correct table");
          const offsets = [...raw.slice(start).matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
          const wrong = offsets.filter((o) => !/^\d+ 0 obj/.test(raw.slice(o, o + 20))).length;
          if (wrong) fail("files:pdf", what, `${wrong} of ${offsets.length} object positions are wrong`, "a correct table", "high");
          if ((await pdfText(bytes)).pages !== 1) fail("files:pdf", what, "not one page", "one page");
        });
    }
    const all = sheets();
    if (all.length && step("files:pdf", `${name} all sheets`))
      await each("files:pdf", { drawing: name, all: true }, async () => {
        const two = s();
        x(two, "layout.add", { name: "Extra sheet" });
        const r = await pdfText(Buffer.from(x(two, "export.pdf", { all: true }).base64, "base64"));
        if (r.pages !== all.length + 1) fail("files:pdf", { drawing: name, all: true }, `${r.pages} pages for ${all.length + 1} sheets`, "one page a sheet");
      });
  }
  for (const [tool, args] of [["export.png", { width: 1 }], ["export.png", { width: 0 }], ["export.png", { width: 200_000 }], ["export.svg", { scale: 1e12 }], ["export.pdf", { scale: 1e-12 }], ["export.pdf", { scale: 1e12 }], ["export.svg", { margin: -1e9 }], ["export.png", { background: "nonsense" }], ["export.svg", { background: '"/><script>' }]] as const) {
    if (!step("files:odd export", `${tool} ${JSON.stringify(args)}`)) continue;
    const t = performance.now();
    const r = execute(opened("sheet"), tool, { ...args });
    if (!r.ok && r.error.code === "internal") fail(tool, args, r.error.message, "a refusal in plain words", "high");
    if (performance.now() - t > 10_000) fail(tool, args, "took over 10 s", "an answer within seconds");
    if (r.ok && tool === "export.svg")
      await each(tool, args, () => {
        const svg = (r.data as any).content as string;
        if (notNumbers(svg)) fail(tool, args, `the SVG holds ${notNumbers(svg)}`, "only numbers");
        new Resvg(svg, { fitTo: { mode: "width", value: 100 } }).render();
      });
  }
}

// ---------------------------------------------------------------- Excel and cutting files

/** Every XML part has its tags closed in order and no bare & or <. */
function wellFormed(xml: string): boolean {
  const open: string[] = [];
  const rest = xml.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, "").replace(/<(\/?)([\w:.-]+)(?:\s+[\w:.-]+\s*=\s*"[^"<]*")*\s*(\/?)>/g, (_, close, tag, self) => {
    if (close) return open.pop() === tag ? "" : "<";
    if (!self) open.push(tag);
    return "";
  });
  return !open.length && !rest.includes("<") && !/&(?!amp;|lt;|gt;|quot;|apos;|#)/.test(rest);
}

function workbook(bytes: Uint8Array, tool: string, what: unknown): string {
  let all = "";
  for (const [file, data] of Object.entries(unzipSync(bytes))) {
    if (!file.endsWith(".xml") && !file.endsWith(".rels")) continue;
    const xml = strFromU8(data);
    all += xml;
    if (!wellFormed(xml)) fail(tool, what, `${file} is not well-formed XML`, "a file Excel opens", "high");
    if (/>(NaN|Infinity|undefined)</.test(xml)) fail(tool, what, `${file} holds ${/>(NaN|Infinity|undefined)</.exec(xml)![1]}`, "numbers", "high");
  }
  return all;
}

async function sheetsAndCuts() {
  const walls: [string, Record<string, unknown>][] = [
    ["composite", {}],
    ["phenolic", { system: "phenolic" }],
    ["plain", { system: "plain" }],
    ["odd words", { finish: ODD, prefix: "A<&>/" }],
    ["gable", { width: undefined, height: undefined, outline: [[0, 0], [6000, 0], [6000, 3000], [3000, 4500], [0, 3000]] }],
    ["feet", {}],
  ];
  for (const [name, extra] of walls) {
    if (!step("files:cuts", name)) continue;
    const what = { wall: name, ...extra };
    await each("files:cuts", what, () => {
      const s = new Session(newDocument());
      x(s, "doc.set", { units: name === "feet" ? "architectural" : "mm" });
      const args = Object.fromEntries(Object.entries({ width: 6000, height: 3000, panelWidth: 1200, panelHeight: 1500, ...extra }).filter(([, v]) => v !== undefined));
      const id = x(s, "draw.panels", args).group;
      if (name === "phenolic") x(s, "draw.fixings", { layout: id });
      const info = x(s, "panels.info", { id });
      const list = workbook(Buffer.from(x(s, "panels.export", { id }).base64, "base64"), "files:excel", what);
      const rows = (list.match(/<row /g) ?? []).length;
      if (rows <= info.count) fail("files:excel", what, `${rows} rows for ${info.count} panels`, "a row for every panel", "high");
      const cut = x(s, "panels.cut", { id });
      const zip = unzipSync(Buffer.from(cut.base64, "base64"));
      const dxfs = Object.keys(zip).filter((f) => f.endsWith(".dxf"));
      if (dxfs.length !== cut.files.length) fail("files:cuts", what, `${dxfs.length} DXF files, the answer lists ${cut.files.length}`, "the same");
      const total = cut.files.reduce((n: number, f: any) => n + f.count, 0);
      if (total !== info.count) fail("files:cuts", what, `the files cover ${total} panels of ${info.count}`, "every panel", "high");
      for (const f of cut.files) {
        if (!zip[f.name]) return fail("files:cuts", what, `${f.name} is not in the zip`, "it is there", "high");
        const part = new Session(newDocument());
        x(part, "doc.set", { units: name === "feet" ? "inches" : "mm" });
        x(part, "import.dxf", { text: strFromU8(zip[f.name]) });
        const layer = part.doc.layers.find((l) => l.name === "CUT");
        const outline = part.doc.entities.filter((e) => e.layerId === layer?.id);
        if (!outline.length) return fail("files:cuts", what, `${f.name} has nothing on layer CUT`, "the outline", "high");
        const b = x(part, "bbox", { ids: outline.map((e) => e.id) });
        const box = b.bbox ?? b;
        const w = Array.isArray(box) ? box[2] - box[0] : box.maxX - box.minX;
        const h = Array.isArray(box) ? box[3] - box[1] : box.maxY - box.minY;
        if (Math.abs(w - f.width) > 0.05 || Math.abs(h - f.height) > 0.05) return fail("files:cuts", what, `${f.name} is ${w.toFixed(2)} x ${h.toFixed(2)} mm, the list says ${f.width} x ${f.height}`, "the listed size, 1:1", "high");
      }
      workbook(zip["Cutting list.xlsx"], "files:cuts", what);
    });
  }
}

// ---------------------------------------------------------------- shapes for a CNC machine

/** Round parts cut from round parts: the file must hold true arcs, the right size, and pass its own check when opened again. */
async function cncFiles() {
  const drawings: [string, { parts: number; holes: number; area: number }, (s: Session) => void][] = [
    ["plate with round holes", { parts: 1, holes: 3, area: 300 * 200 - Math.PI * (40 ** 2 + 5 ** 2 + 1.5 ** 2) }, (s) => {
      const p = x(s, "draw.rect", { from: [50, 50], to: [350, 250] }).created[0];
      const holes = [[150, 150, 40], [300, 200, 5], [300, 100, 1.5]].map(([a, b, r]) => x(s, "draw.circle", { center: [a, b], r }).created[0]);
      x(s, "boolean", { op: "subtract", ids: [p, ...holes] });
    }],
    ["slot of lines and arcs", { parts: 1, holes: 0, area: 100 * 40 + Math.PI * 400 }, (s) => {
      x(s, "draw.line", { from: [0, 0], to: [100, 0] });
      x(s, "draw.line", { from: [0, 40], to: [100, 40] });
      x(s, "draw.arc", { center: [100, 20], r: 20, startDeg: -90, endDeg: 90 });
      x(s, "draw.arc", { center: [0, 20], r: 20, startDeg: 90, endDeg: 270 });
    }],
    ["slots with room in their corners", { parts: 1, holes: 2, area: 300 * 200 - 2 * 60 * 18 - 8 * 3.334 ** 2 * (Math.PI / 2 - 1) }, (s) => {
      x(s, "draw.rect", { from: [0, 0], to: [300, 200] });
      for (const y of [40, 120]) x(s, "draw.rect", { from: [100, y], to: [160, y + 18] });
      x(s, "corners.relieve", { cutter: "1/4 in" });
    }],
    ["ellipse with a text", { parts: 1, holes: 0, area: Math.PI * 200 * 70 }, (s) => {
      x(s, "draw.ellipse", { center: [0, 0], rx: 200, ry: 70, rotationDeg: 20 });
      x(s, "draw.text", { at: [0, 0], text: "PART" });
    }],
  ];
  for (const [name, want, draw] of drawings) {
    for (const units of ["mm", "in"]) {
      const what = `${name}, ${units}`;
      if (!step("files:cnc", what)) continue;
      await each("files:cnc", what, () => {
        const s = new Session(newDocument());
        x(s, "doc.set", { units: "mm" });
        draw(s);
        const r = x(s, "export.cut", { units });
        if (!r.ready || r.parts !== want.parts || r.holes !== want.holes) fail("files:cnc", what, `ready ${r.ready}, ${r.parts} parts, ${r.holes} holes`, JSON.stringify(want), "high");
        if (notNumbers(r.content)) fail("files:cnc", what, `the DXF holds ${notNumbers(r.content)}`, "only numbers", "high");
        if (/\n(TEXT|MTEXT|DIMENSION|HATCH|SPLINE|ELLIPSE|INSERT)\r?\n/.test(r.content)) fail("files:cnc", what, "more than lines, arcs and circles", "only what is cut", "high");
        const back = new Session(newDocument());
        x(back, "import.dxf", { text: r.content });
        const again = x(back, "cut.check", { units });
        if (!again.ready || again.parts !== want.parts || Math.abs(again.width - r.width) > 0.001 || Math.abs(again.height - r.height) > 0.001) fail("files:cnc", what, `opened again: ready ${again.ready}, ${again.width} x ${again.height}`, `${r.width} x ${r.height}`, "high");
        const areas = back.doc.entities.map((e) => entityAreaAndPerimeter(e)?.area ?? 0).sort((a, b) => b - a);
        const area = areas[0] - areas.slice(1).reduce((a, b) => a + b, 0);
        if (Math.abs(area - want.area) > want.area * 0.002) fail("files:cnc", what, `the area is ${area.toFixed(1)} mm2`, want.area.toFixed(1), "high");
      });
    }
  }
}

// ---------------------------------------------------------------- .tcad files and damaged input

/** The same text damaged in a repeatable way. */
function damaged(text: string): [string, string][] {
  const out: [string, string][] = [["empty", ""], ["words", "not a drawing"], ["cut in half", text.slice(0, text.length >> 1)], ["last tenth missing", text.slice(0, Math.floor(text.length * 0.9))], ["doubled", text + text]];
  const lines = text.split("\n");
  for (let i = 0; i < 12; i++) {
    const at = Math.floor((lines.length * (i + 0.5)) / 12);
    for (const [how, put] of [["gone", null], ["letters", "abc"], ["huge", "1e999"], ["negative", "-5"]] as const) {
      if (i % 4 !== ["gone", "letters", "huge", "negative"].indexOf(how)) continue;
      const copy = [...lines];
      if (put === null) copy.splice(at, 1);
      else copy[at] = put;
      out.push([`line ${at} ${how}`, copy.join("\n")]);
    }
  }
  return out;
}

/** Values swapped inside the JSON of a saved drawing. */
function broken(doc: CadDocument): [string, string][] {
  const out: [string, string][] = [];
  const json = JSON.parse(serializeDocument(doc));
  const root = json.doc ?? json;
  const holder = json.doc ? "doc." : "";
  const spots: [string, (d: any) => [any, string]][] = [["entities", (d) => [d, "entities"]], ["layers", (d) => [d, "layers"]], ["units", (d) => [d, "units"]], ["activeLayerId", (d) => [d, "activeLayerId"]], ["sheet", (d) => [d, "sheet"]], ["symbols", (d) => [d, "symbols"]], ["layouts", (d) => [d, "layouts"]]];
  for (const i of [0, 4, 6, 9, 12, 13]) for (const k of Object.keys(root.entities?.[i] ?? {})) spots.push([`entities.${i}.${k}`, (d) => [d.entities[i], k]]);
  for (const [path, find] of spots) {
    for (const [how, value] of [["missing", undefined], ["null", null], ["a word", "abc"], ["a number", -5]] as const) {
      const copy = structuredClone(json);
      const [o, k] = find(holder ? copy.doc : copy);
      if (value === undefined) delete o[k];
      else o[k] = value;
      out.push([`${path} ${how}`, JSON.stringify(copy)]);
    }
  }
  return out;
}

async function broke() {
  const good = serializeDocument(opened("sheet").doc);
  const cases = [...damaged(JSON.stringify(JSON.parse(good), null, 1)), ...broken(opened("shapes").doc), ...broken(opened("sheet").doc).filter(([n]) => n.startsWith("layouts"))];
  for (const [how, text] of cases) {
    const tool = "files:damaged tcad";
    if (!step(tool, how)) continue;
    let doc: CadDocument;
    try {
      doc = parseDocument(text).doc;
    } catch (e) {
      if (!/FileFormatError/.test((e as Error).constructor.name)) fail(tool, how, `opening crashes: ${(e as Error).message}`, "a refusal in plain words", "high");
      continue;
    }
    // It opened, so it has to be usable: list, save, draw and export.
    await each(tool, how, () => {
      const s = new Session();
      s.load(doc);
      x(s, "list");
      x(s, "draw.line", { from: [0, 0], to: [1, 1] });
      x(s, "export.svg");
      x(s, "export.dxf");
      x(s, "export.pdf");
      parseDocument(serializeDocument(s.doc));
    });
  }
  const dxfText = x(opened("sheet"), "export.dxf").content as string;
  for (const [how, text] of damaged(dxfText.replace(/\r/g, ""))) {
    const tool = "files:damaged dxf";
    if (!step(tool, how)) continue;
    const s = new Session();
    const t = performance.now();
    const r = execute(s, "import.dxf", { text });
    if (performance.now() - t > 10_000) fail(tool, how, "took over 10 s", "an answer within seconds");
    if (!r.ok) {
      if (r.error.code === "internal") fail(tool, how, r.error.message, "a refusal in plain words", "high");
      continue;
    }
    // Text that is no DXF at all must not be taken for an empty drawing.
    if (!s.doc.entities.length) {
      if (how === "empty" || how === "words") fail(tool, `import.dxf of ${JSON.stringify(text)} into a drawing`, "accepted: the drawing is replaced by an empty one", "a refusal: it is not a DXF", "medium");
      continue;
    }
    await each(tool, how, () => {
      x(s, "export.svg");
      parseDocument(serializeDocument(s.doc));
      const bad = /:(null)[,}]/.test(JSON.stringify(s.doc.entities));
      if (bad) fail(tool, how, "objects with numbers that are not finite", "finite numbers", "high");
    });
  }
}

// ---------------------------------------------------------------- `tcad` on a file

async function cli() {
  const dir = mkdtempSync(join(tmpdir(), "temari-cli-"));
  const tool = "files:tcad on a file";
  const file = join(dir, "a.tcad");
  const read = () => JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), savedAt: 0 });
  const tcad = (...argv: string[]) => run(argv);
  if (step(tool, "draw, undo, redo, batch"))
    await each(tool, "new, draw, undo, redo", () => {
      const must = (...argv: string[]) => {
        const r = tcad(...argv);
        if (r.code !== 0) fail(tool, argv.join(" "), `exit ${r.code}: ${r.stdout.slice(0, 150)}`, "it works", "high");
      };
      must("new", file, "--units", "mm");
      const states = [read()];
      for (const argv of [["line", file, "--from", "0,0", "--to", "100,0"], ["rect", file, "--from", "0,0", "--to", "40,30"], ["draw.text", file, "--text", ODD, "--at", "5,5"], ["layer.add", file, "--name", "B"], ["doc.set", file, "--units", "inches"], ["layout.add", file, "--name", "S1"]]) {
        must(...argv);
        states.push(read());
      }
      for (let i = states.length - 2; i >= 0; i--) {
        must("undo", file);
        if (read() !== states[i]) return fail(tool, `undo ${states.length - 1 - i} times`, "the file is not as it was", "the earlier drawing", "high");
      }
      for (let i = 1; i < states.length; i++) {
        must("redo", file);
        if (read() !== states[i]) return fail(tool, `redo ${i} times`, "the file is not as it was", "the later drawing", "high");
      }
      const before = read();
      const r = tcad("batch", file, "--args", "{}");
      const bad = tcad("move", file, "--ids", "nosuch", "--by", "1,1");
      const flag = tcad("line", file, "--from", "0,0", "--to", "1,1", "--colour", "red");
      if (bad.code === 0 || flag.code === 0) fail(tool, "move of a missing id, or an unknown flag", "exit 0", "an error");
      if (r.stderr.includes("at ") || bad.stdout.includes("Unexpected error")) fail(tool, "bad calls", "a crash message", "plain words");
      if (read() !== before) fail(tool, "refused calls", "the file changed", "unchanged", "high");
      must("line", file, "--from", "0,0", "--to", "1,1", "--dry-run");
      if (read() !== before) fail(tool, "--dry-run", "the file changed", "unchanged", "high");
      must("export.pdf", file, "--out", join(dir, "a.pdf"));
      must("export.png", file, "--out", join(dir, "a.png"), "--width", "200");
    });
  if (step(tool, "damaged files"))
    await each(tool, "a damaged file", () => {
      for (const text of ["", "{", "not a drawing", "[]", '{"version":999}']) {
        writeFileSync(file, text);
        const r = tcad("line", file, "--from", "0,0", "--to", "1,1");
        if (r.code === 0) fail(tool, `line on a file holding ${JSON.stringify(text)}`, "exit 0, the file is replaced", "an error", "high");
        else if (readFileSync(file, "utf8") !== text) fail(tool, `line on a file holding ${JSON.stringify(text)}`, "the file changed", "left alone", "high");
      }
      if (tcad("list", join(dir, "missing.tcad")).code === 0) fail(tool, "list on a missing file", "exit 0", "an error");
    });
  rmSync(dir, { recursive: true, force: true });
}

export const fileGroups: Record<string, () => Promise<void>> = { "files:dxf": dxf, "files:pictures": pictures, "files:panels": sheetsAndCuts, "files:cnc": cncFiles, "files:damaged": broke, "files:cli": cli };
