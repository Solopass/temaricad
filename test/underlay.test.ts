// A picture behind the drawing: its place and size, saving, export, and turning a 3D view to match it.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { type OrbitView } from "../src/kernel/solidViews";
import { cameraFor } from "../src/kernel/camera3d";
import { boxCorners, matchView } from "../src/kernel/matchView";
import { imageSize } from "../src/kernel/underlay";
import { run as cli } from "../src/cli/run";
import { newDocument } from "../src/state/useDocumentStore";

const start = () => {
  const s = new Session(newDocument());
  const run = (command: string, args: Record<string, unknown> = {}) => {
    const r = execute(s, command, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  return { s, run };
};
/** 4 x 2 pixels. */
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAADklEQVR4nGP4z8AARwwAIeYD/Y1eJu8AAAAASUVORK5CYII=";
const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1200, y: 300, z: 1500 } };

test("the size is read from PNG and JPEG, and nothing else is a picture", () => {
  expect(imageSize(PNG)).toEqual({ w: 4, h: 2 });
  const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 11, 8, 0, 30, 1, 44, 1, 1, 0x11, 0];
  expect(imageSize(`data:image/jpeg;base64,${btoa(String.fromCharCode(...jpeg))}`)).toEqual({ w: 300, h: 30 });
  expect(imageSize("data:image/svg+xml;base64,PHN2Zy8+")).toBeNull();
  expect(imageSize(`data:image/png;base64,${btoa("hello there, this is text")}`)).toBeNull();
});

test("put, scale by a known length, save, undo, remove", () => {
  const { s, run } = start();
  expect(run("underlay.set", { image: PNG, at: [100, 50], width: 400 })).toMatchObject({ at: [100, 50], width: 400, height: 200, fade: 0.5 });
  // 100 mm on the drawing is really 1000: ten times as large, about the first point.
  expect(run("underlay.set", { scale: { from: [200, 50], to: [300, 50], length: 1000 }, fade: 0.2 })).toMatchObject({ at: [-800, 50], width: 4000, height: 2000, fade: 0.2 });
  const back = parseDocument(serializeDocument(s.doc));
  expect(back.warnings).toEqual([]);
  expect(back.doc.underlay).toEqual(s.doc.underlay);
  expect(back.doc.underlayImage).toBe(PNG);
  run("underlay.remove");
  expect(s.doc.underlayImage).toBeUndefined();
  run("undo");
  expect(s.doc.underlayImage).toBe(PNG);
  run("undo");
  expect(run("underlay.info").picture).toMatchObject({ width: 400 });
  const file = JSON.parse(serializeDocument(s.doc));
  file.document.underlayImage = "javascript:alert(1)";
  expect(parseDocument(JSON.stringify(file)).doc.underlay).toBeUndefined();
});

test("exports leave the picture out unless asked", () => {
  const { run } = start();
  run("draw.line", { from: [0, 0], to: [10, 10] });
  run("underlay.set", { image: PNG, at: [0, 0], width: 400 });
  expect(run("export.svg").content).not.toContain("<image");
  expect(run("export.svg", { underlay: true }).content).toMatch(/<image href="data:image\/png[^>]*opacity="0.5"/);
});

const views: OrbitView[] = [
  { turn: 35, tilt: 20, perspective: 35 },
  { turn: -52, tilt: 8, perspective: 60 },
  { turn: 28, tilt: 12, perspective: 25, shiftX: 0.3, shiftY: -0.2 },
  { turn: 150, tilt: -15, perspective: 45, shiftX: -0.15 },
];
for (const view of views)
  test(`the viewpoint is found again: ${JSON.stringify(view)}`, () => {
    const cam = cameraFor(view, box);
    const pts = boxCorners(box).slice(0, 7).map(({ p }) => ({ p, at: { x: cam.project(p).x * 0.4 + 900, y: cam.project(p).y * 0.4 - 70 } }));
    const m = matchView(box, pts);
    expect(m.off).toBeLessThan(0.01);
    expect(m.view.turn).toBeCloseTo(view.turn, 1);
    expect(m.view.tilt).toBeCloseTo(view.tilt, 1);
    expect(m.view.perspective).toBeCloseTo(view.perspective, 0);
    expect(m.k).toBeCloseTo(0.4, 2);
    // Corners picked by hand are a little off; the view is still about right.
    const rough = matchView(box, pts.map((c, i) => ({ p: c.p, at: { x: c.at.x + ((i * 7) % 5) - 2, y: c.at.y + ((i * 3) % 5) - 2 } })));
    expect(rough.off).toBeLessThan(3);
    expect(Math.abs(rough.view.turn - view.turn)).toBeLessThan(6);
  });

test("solids.match turns a view onto the picture and its callouts come along", () => {
  const { s, run } = start();
  const g = run("draw.wall3d", { from: "aluminum-composite", at: [0, 0], notes: true }).group;
  const before = run("solids.info", { id: g });
  const tip = () => (s.doc.entities.find((e) => e.kind === "text" && e.callout) as any).callout.points[0];
  const old = tip();
  const target = cameraFor({ turn: 40, tilt: 15, perspective: 50 }, box);
  const names = boxCorners(box).slice(0, 7);
  const corners = Object.fromEntries(names.map((c) => [c.name, [target.project(c.p).x + 5000, target.project(c.p).y]]));
  const r = run("solids.match", { id: g, corners });
  expect(r.group).toBe(g);
  expect(r.bbox[0]).toBeGreaterThan(4000);
  expect(typeof before.view === "string" || before.view.turn !== r.view.turn).toBe(true);
  expect(run("solids.info", { id: g }).view).toEqual(r.view);
  expect(tip().x - old.x).toBeGreaterThan(3000);
  expect(execute(s, "solids.match", { id: g, corners: { "left front bottom": [0, 0] } })).toMatchObject({ ok: false, error: { message: expect.stringContaining("at least 4") } });
  expect(execute(s, "solids.match", { id: g, corners: { "insulation: middle": [0, 0] } })).toMatchObject({ ok: false, error: { message: expect.stringContaining("no corner") } });
});

test("the command line takes a picture by file name, and nothing but a picture", () => {
  const dir = mkdtempSync(join(tmpdir(), "tcad-pic-"));
  try {
    const f = (n: string) => join(dir, n);
    writeFileSync(f("a.png"), Buffer.from(PNG.split(",")[1], "base64"));
    writeFileSync(f("secret.png"), "password");
    cli(["new", f("d.tcad")]);
    expect(JSON.parse(cli(["underlay.set", f("d.tcad"), "--image", f("a.png")]).stdout).data).toMatchObject({ pixels: [4, 2] });
    for (const bad of ["secret.png", "none.png"]) expect(cli(["underlay.set", f("d.tcad"), "--image", f(bad)]).code).not.toBe(0);
    expect(cli(["batch", f("d.tcad")], { stdin: () => JSON.stringify({ command: "underlay.set", args: { image: f("secret.png") } }) }).code).not.toBe(0);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("a long answer reaches a pipe whole", () => {
  const r = Bun.spawnSync(["bun", "src/cli/main.ts", "schema"], { stdout: "pipe" });
  const text = r.stdout.toString();
  expect(text.length).toBeGreaterThan(65536);
  expect(JSON.parse(text).ok).toBe(true);
});
