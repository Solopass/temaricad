// Gaps found by drawing a floor plan with the CLI: text, hatch, title block, door hinge, symbol list, regions at doorways, DXF round trip.
import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { entityAreaAndPerimeter } from "../src/kernel/regionOps";
import type { Entity } from "../src/kernel/types";

const fresh = () => {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  return s;
};
const ok = (r: ReturnType<typeof execute>) => {
  expect(r.ok).toBe(true);
  return (r as { data: Record<string, any> }).data;
};
// A 4 m x 3 m room (centre lines), 100 mm walls, justified inward so the clear room is exactly 3.9 x 2.9 m... walls centred here.
const room = (s: Session) => {
  for (const [id, a, b] of [
    ["s", [0, 0], [4000, 0]],
    ["e", [4000, 0], [4000, 3000]],
    ["n", [4000, 3000], [0, 3000]],
    ["w", [0, 3000], [0, 0]],
  ] as const)
    ok(execute(s, "draw.wall", { id, from: a, to: b, thickness: 100 }));
};

describe("draw.text", () => {
  test("adds a text entity; height is paper mm, newline escapes split lines", () => {
    const s = fresh();
    const d = ok(execute(s, "draw.text", { id: "t", text: "KITCHEN\\nNOOK", at: [100, 200], height: 3.5, align: "center", rotationDeg: 90 }));
    expect(d.created).toEqual(["t"]);
    const t = s.doc.entities[0] as Extract<Entity, { kind: "text" }>;
    expect(t.text).toBe("KITCHEN\nNOOK");
    expect(t.height).toBe(3.5);
    expect(t.align).toBe("center");
    expect(t.rotation).toBeCloseTo(Math.PI / 2);
    expect(execute(s, "draw.text", { text: "", at: [0, 0] }).ok).toBe(false);
    expect(execute(s, "draw.text", { text: "x", at: [0, 0], height: -1 }).ok).toBe(false);
    expect(execute(s, "draw.text", { text: "x", at: [0, 0], align: "middle" }).ok).toBe(false);
  });
});

describe("draw.hatch", () => {
  test("fills the enclosed room, with a hole for a shape inside, and fails when open", () => {
    const s = fresh();
    room(s);
    ok(execute(s, "draw.rect", { id: "post", from: [1000, 1000], to: [1500, 1500] }));
    const d = ok(execute(s, "draw.hatch", { at: [2000, 1500], pattern: "wood", scale: 2, id: "h" }));
    expect(d.created).toEqual(["h"]);
    const h = s.doc.entities.find((e) => e.id === "h") as Extract<Entity, { kind: "polyline" }>;
    expect(h.style?.fill).toBe("wood");
    expect(h.style?.fillScale).toBe(2);
    expect(h.holes?.length).toBe(1);
    const m = entityAreaAndPerimeter(h)!;
    expect(m.area).toBeCloseTo(3900 * 2900 - 500 * 500, -3);
    // Outside the walls there is no closed region.
    const bad = execute(s, "draw.hatch", { at: [9000, 9000] });
    expect(bad.ok).toBe(false);
    expect((bad as { error: { code: string } }).error.code).toBe("no_result");
    expect(execute(s, "draw.hatch", { at: [2000, 1500], pattern: "nope" }).ok).toBe(false);
  });

  test("a door in a wall does not leak the region, and its swing does not cut it", () => {
    const s = fresh();
    room(s);
    ok(execute(s, "opening.add", { wall: "s", symbol: "builtin:door-single", at: 2000 }));
    const d = ok(execute(s, "draw.hatch", { at: [2000, 1500], id: "h" }));
    expect(d.created).toEqual(["h"]);
    const h = s.doc.entities.find((e) => e.id === "h")!;
    // The whole clear room (3900 x 2900) plus half the wall thickness across the 914 mm doorway, no swing pocket left out.
    const m = entityAreaAndPerimeter(h)!;
    expect(m.area).toBeGreaterThan(3900 * 2900 - 1);
    expect(m.area).toBeLessThan(3900 * 2900 + 914.4 * 50 + 1);
  });
});

describe("doc.titleBlock", () => {
  test("sets only the fields given, undoes, and reads back", () => {
    const s = fresh();
    const a = ok(execute(s, "doc.titleBlock", { title: "PLAN", sheetNo: "A-1" }));
    expect(a.titleBlock.title).toBe("PLAN");
    expect(a.titleBlock.sheetNo).toBe("A-1");
    ok(execute(s, "doc.titleBlock", { drawnBy: "JC" }));
    expect(s.doc.titleBlock?.title).toBe("PLAN");
    expect(s.doc.titleBlock?.drawnBy).toBe("JC");
    expect(ok(execute(s, "doc.titleBlock", {})).titleBlock.title).toBe("PLAN");
    s.undo();
    expect(s.doc.titleBlock?.drawnBy).toBe("");
    expect(execute(s, "doc.titleBlock", { title: 5 }).ok).toBe(false);
    ok(execute(s, "draw.line", { from: [0, 0], to: [1000, 0] }));
    expect(ok(execute(s, "export.svg", { titleBlock: true })).content as string).toContain("A-1");
  });
});

describe("opening.add hingeFlip", () => {
  test("hingeFlip overrides the automatic hinge side, and misfits explain themselves", () => {
    const s = fresh();
    room(s);
    ok(execute(s, "opening.add", { wall: "s", symbol: "Door (single swing)", at: 1000 }));
    ok(execute(s, "opening.add", { wall: "s", symbol: "Door (single swing)", at: 3000, hingeFlip: false }));
    ok(execute(s, "opening.add", { wall: "n", symbol: "Door (single swing)", at: 1000, hingeFlip: true }));
    const flips = (id: string) => (s.doc.entities.find((e) => e.id === id) as Extract<Entity, { kind: "wall" }>).openings!.map((o) => o.hingeFlip);
    // Automatic: nearer the start of the wall -> not flipped; nearer the end -> flipped. Explicit values win.
    expect(flips("s")).toEqual([false, false]);
    expect(flips("n")).toEqual([true]);
    ok(execute(s, "opening.add", { wall: "e", symbol: "builtin:door-single", at: 2500 }));
    expect(flips("e")).toEqual([true]);
    const bad = execute(s, "opening.add", { wall: "w", symbol: "builtin:door-double", at: 1500, scale: 4 });
    expect(bad.ok).toBe(false);
    expect((bad as { error: { message: string } }).error.message).toMatch(/mm wide.*does not fit/);
    const noOpening = execute(s, "opening.add", { wall: "w", symbol: "builtin:north", at: 1500 });
    expect((noOpening as { error: { message: string } }).error.message).toMatch(/no wall opening/);
    expect(execute(s, "opening.add", { wall: "w", symbol: "builtin:door-single", at: 1500, hingeFlip: "yes" }).ok).toBe(false);
  });
});

describe("symbol.list", () => {
  test("includes the built-ins so doors and windows can be found by name", () => {
    const s = fresh();
    const list = ok(execute(s, "symbol.list", {})).symbols as { id: string; name: string; builtin?: boolean; opening?: number }[];
    const door = list.find((x) => x.id === "builtin:door-single")!;
    expect(door.builtin).toBe(true);
    expect(door.opening).toBeCloseTo(914.4);
    expect(list.some((x) => x.name === "North Arrow")).toBe(true);
    ok(execute(s, "symbol.place", { symbol: "North Arrow", at: [0, 0] }));
    expect((ok(execute(s, "symbol.list", {})).symbols as { id: string; builtin?: boolean }[]).find((x) => x.id === "builtin:north")?.builtin).toBeUndefined();
  });
});

describe("DXF round trip of a drawing with an annotation scale", () => {
  test("layer scale, text size and a wall's solid fill survive", () => {
    const s = fresh();
    ok(execute(s, "layer.add", { id: "ann", name: "Annotations", scale: 48 }));
    ok(execute(s, "draw.text", { id: "t", text: "ROOM", at: [500, 500], height: 3 }));
    ok(execute(s, "draw.wall", { id: "w", from: [0, 0], to: [3000, 0], thickness: 150 }));
    ok(execute(s, "style", { ids: ["w"], fill: "solid" }));
    const dxf = exportDxf(s.doc, s.index.ctx ?? {});
    const back = importDxf(dxf, { units: "mm" }).doc;
    const layer = back.layers.find((l) => l.name === "Annotations")!;
    expect(layer.scale).toBe(48);
    const t = back.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    // Paper height 3 mm at scale 48 is 144 mm on the model; after the round trip it is still 3 on a scale-48 layer.
    expect(t.height).toBeCloseTo(3, 3);
    const filled = back.entities.filter((e) => e.style?.fill === "solid");
    expect(filled.length).toBe(1);
    expect(filled[0].kind).toBe("wall");
  });
});

describe("DXF keeps exact layer names and colours", () => {
  test("a name with spaces, an ampersand and lower case, and a colour off the AutoCAD palette, come back as written", () => {
    const s = fresh();
    ok(execute(s, "layer.add", { id: "dw", name: "Doors & Windows", color: "#0050a0" }));
    ok(execute(s, "draw.line", { id: "l", from: [0, 0], to: [100, 0], style: { color: "#123456" } }));
    const dxf = exportDxf(s.doc, s.index.ctx ?? {});
    expect(dxf).toContain("\r\nDoors & Windows\r\n");
    const back = importDxf(dxf, { units: "mm" }).doc;
    const layer = back.layers.find((l) => l.name === "Doors & Windows")!;
    expect(layer).toBeTruthy();
    expect(layer.color).toBe("#0050a0");
    expect(back.entities.find((e) => e.kind === "line")?.style?.color).toBe("#123456");
  });
});

describe("layout and sheet commands", () => {
  test("doc.sheet, layout.add, list, plot as SVG/PDF, delete", () => {
    const s = fresh();
    ok(execute(s, "draw.line", { from: [0, 0], to: [8000, 0] }));
    ok(execute(s, "doc.titleBlock", { title: "SHEET" }));
    const sh = ok(execute(s, "doc.sheet", { paper: "a4", landscape: true }));
    expect(sh.mm.w).toBeCloseTo(297);
    const l = ok(execute(s, "layout.add", { name: "A-101", scale: 40 }));
    expect(l.viewport.cx).toBeCloseTo(4000);
    expect(execute(s, "layout.add", { name: "A-101" }).ok).toBe(false);
    expect((ok(execute(s, "layout.list", {})).layouts as unknown[]).length).toBe(1);
    const svg = ok(execute(s, "export.svg", { layout: "A-101" })).content as string;
    expect(svg).toContain("SHEET");
    expect(svg).toContain('width="297mm"');
    expect(ok(execute(s, "export.pdf", { layout: "A-101" })).pages).toBe(1);
    s.undo();
    expect(s.doc.layouts).toBeUndefined();
    s.redo();
    ok(execute(s, "layout.delete", { layout: "A-101" }));
    expect(s.doc.layouts).toBeUndefined();
    expect(execute(s, "layout.delete", { layout: "A-101" }).ok).toBe(false);
  });
});

describe("DXF round trip keeps walls as walls", () => {
  test("a wall with its openings, thickness and justification comes back as one wall; its loose geometry does not", () => {
    const s = fresh();
    ok(execute(s, "draw.wall", { id: "w", from: [0, 0], to: [6000, 0], thickness: 150, justify: "left" }));
    ok(execute(s, "opening.add", { wall: "w", symbol: "builtin:door-single", at: 1500, hingeFlip: true }));
    ok(execute(s, "opening.add", { wall: "w", symbol: "builtin:window", at: 4000, swingFlip: true }));
    ok(execute(s, "draw.line", { id: "after", from: [0, 500], to: [100, 500] }));
    const back = importDxf(exportDxf(s.doc, s.index.ctx ?? {}), { units: "mm" }).doc;
    expect(back.entities.map((e) => e.kind).sort()).toEqual(["line", "wall"]);
    const w = back.entities.find((e) => e.kind === "wall") as Extract<Entity, { kind: "wall" }>;
    expect(w.b.x).toBeCloseTo(6000, 3);
    expect(w.thickness).toBeCloseTo(150, 3);
    expect(w.justify).toBe("left");
    expect(w.openings?.map((o) => [Math.round(o.at), Math.round(o.width), o.symbolId, !!o.hingeFlip, !!o.swingFlip])).toEqual([
      [1500, 914, "builtin:door-single", true, false],
      [4000, 914, "builtin:window", true, true],
    ]);
  });
});

describe("dimensions attach to wall faces", () => {
  test("a dimension between two wall face corners follows the wall when it moves", () => {
    const s = fresh();
    ok(execute(s, "draw.wall", { id: "w1", from: [0, 0], to: [0, 3000], thickness: 100 }));
    ok(execute(s, "draw.wall", { id: "w2", from: [4000, 0], to: [4000, 3000], thickness: 100 }));
    // The clear span runs between faces (x = 50 and x = 3950), which are not on either wall's centre line.
    ok(execute(s, "draw.dim", { id: "d", type: "horizontal", from: [50, 0], to: [3950, 0], offset: -400, attach: ["w1", "w2"] }));
    const d = () => s.doc.entities.find((e) => e.id === "d") as Extract<Entity, { kind: "dimension" }>;
    expect(d().refs.map((r) => r?.handle)).toEqual(["corner:a1", "corner:a2"]);
    ok(execute(s, "move", { ids: ["w2"], by: [500, 0] }));
    expect(d().points[1].x).toBeCloseTo(4450);
  });
});
