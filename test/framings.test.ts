// How a roof is framed (kernel/framing), draw.framing and the agent's draw_framing.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { headerFor, placesAlong } from "../src/kernel/framing";
import type { CadDocument, TextEntity } from "../src/kernel/types";
import { framingSet, framingsOf, readFraming } from "../src/state/framings";
import { roofsOf } from "../src/state/roof";
import { viewTitles } from "../src/state/viewMarks";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

const IN = 25.4;
const FT = 12 * IN;

test("places run at even distances from a wall, and one stands on each end", () => {
  const at = placesAlong(0, 3000, 600);
  expect(at[0]).toBeLessThan(20);
  expect(at.at(-1)).toBeGreaterThan(2980);
  for (let i = 2; i < at.length - 1; i++) expect(at[i] - at[i - 1]).toBeCloseTo(600, 3);
  // No end where the row goes on over the next part of the house.
  expect(placesAlong(0, 3000, 600, [true, false]).at(-1)).toBeLessThan(2900);
});

test("headers grow with the opening and with the width of the house, and stop where the table stops", () => {
  const size = (width: number, span: number) => headerFor(width * FT, span * FT)?.size.imperial;
  expect(size(4, 28)).toBe("2 - 2x6");
  expect(size(6, 28)).toBe("2 - 2x10");
  expect(size(6, 20)).toBe("2 - 2x8");
  expect(headerFor(20 * FT, 28 * FT)).toBeNull();
  expect(headerFor(3 * FT, 60 * FT)).toBeNull();
  let last = 0;
  for (let w = 2; w <= 8; w += 0.25) {
    const { index } = headerFor(w * FT, 24 * FT)!;
    expect(index).toBeGreaterThanOrEqual(last);
    last = index;
  }
});

type Any = Record<string, any>;
const house = (points: number[][], units = "architectural") => {
  const s = new Session({ ...newDocument(), units } as CadDocument);
  const run = (name: string, args: Any = {}): Any => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as Any;
  };
  points.forEach((p, i) => run("draw.wall", { id: `w${i}`, from: p, to: points[(i + 1) % points.length], thickness: 165.1, justify: "left" }));
  return { s, run };
};
const box = [[0, 0], [12192, 0], [12192, 8534.4], [0, 8534.4]];
const ell = [[0, 0], [12000, 0], [12000, 6000], [5000, 6000], [5000, 10000], [0, 10000]];
const porch = { extras: [{ from: [5000, -1800], to: [7400, 0], name: "Porch" }] };
const texts = (doc: CadDocument) => doc.entities.filter((e): e is TextEntity => e.kind === "text").map((t) => t.text.replace(/\n/g, " "));
const planOf = (s: Session, frame: "trusses" | "rafters" = "trusses") => framingSet(s.doc, roofsOf(s.doc)[0])!.plan({ frame, spacing: 24 * IN, notes: true });

describe("draw.framing", () => {
  test("trusses over the short way, gable ends, headers, porch beam, table, notes and a title", () => {
    const { s, run } = house(box);
    run("opening.add", { wall: "w0", at: 2000, symbol: "builtin:window", width: 4 * FT });
    run("opening.add", { wall: "w2", at: 4000, symbol: "builtin:door-sliding", width: 6 * FT });
    run("draw.roof", porch);
    const r = run("draw.framing");
    expect(r).toMatchObject({ name: "roof framing plan", frame: "trusses", spacing: "2'-0\"", members: { truss: 19, end: 2 } });
    expect(r.headersAndBeams.map((h: Any) => [h.mark, h.size, h.count])).toEqual([["H1", "2 - 2x6", 1], ["H2", "2 - 2x10", 1], ["B1", "2 - 2x10", 3]]);
    expect(viewTitles(s.doc).map((t) => t.name)).toEqual(["ROOF FRAMING PLAN"]);
    const all = texts(s.doc).join(" | ");
    for (const w of ["HEADERS AND BEAMS", "ROOF FRAMING NOTES", 'ROOF TRUSSES AT 24" ON CENTER', "SPAN 28'-0\""]) expect(all).toContain(w);
    expect(run("check").problems).toEqual([]);
    expect(r.bbox.minX).toBeGreaterThan(12192);
  });

  test("every wing is framed across its own ridge", () => {
    for (const form of ["gable", "hip"]) {
      const { s, run } = house(ell, "mm");
      run("draw.roof", { form });
      const { bays } = planOf(s, "rafters");
      const wing = bays.find((b) => b.rect.maxX < 5200 && b.rect.minY > 5000)!;
      expect(wing.run).toBe("x");
      expect(wing.span).toBeCloseTo(5000, 0);
      expect(bays.some((b) => b.run === "y")).toBe(true);
    }
  });

  test("where a wing's roof ends over no wall, an engineer sizes the beam", () => {
    const { run } = house(ell);
    run("draw.roof");
    const r = run("draw.framing");
    expect(r.headersAndBeams).toEqual([expect.objectContaining({ size: "BY AN ENGINEER", count: 1 })]);
    expect(r.notes[0]).toContain("no wall stands");
  });

  test("a hip roof gets rafters and a flat one joists, and neither takes trusses", () => {
    const hip = house(box);
    hip.run("draw.roof", { form: "hip" });
    expect(hip.run("draw.framing").members.rafter).toBeGreaterThan(20);
    expect(execute(hip.s, "draw.framing", { frame: "trusses" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    const flat = house(box);
    flat.run("draw.roof", { form: "flat" });
    expect(flat.run("draw.framing").frame).toBe("joists");
    expect(execute(flat.s, "draw.framing", { frame: "rafters" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("rooms open to the roof in the sections mean rafters", () => {
    const { run } = house(box);
    run("draw.roof");
    run("draw.section", { ceiling: "open" });
    expect(run("draw.framing").frame).toBe("rafters");
  });

  test("a metric drawing says every size once, in mm", () => {
    const { s, run } = house(box, "mm");
    run("opening.add", { wall: "w0", at: 2000, symbol: "builtin:window", width: 1500 });
    run("draw.roof", porch);
    run("draw.framing");
    const all = texts(s.doc).join(" | ");
    expect(all).toContain("OPENINGS UP TO 1500 MM");
    expect(all).not.toContain("mm MM");
    expect(all).not.toContain('"');
  });

  test("check tells when an opening or the roof has changed; again it draws in its place and keeps the choices", () => {
    const { s, run } = house(box);
    run("draw.roof", porch);
    const first = run("draw.framing", { frame: "rafters", spacing: '16"' });
    const before = framingsOf(s.doc)[0];
    run("opening.add", { wall: "w0", at: 2000, symbol: "builtin:window", width: 1200 });
    expect(run("check").problems.map((p: Any) => p.type)).toEqual(["framing"]);
    const again = run("draw.framing");
    expect(again).toMatchObject({ replaced: true, frame: "rafters", spacing: "1'-4\"", group: first.group });
    const now = framingsOf(s.doc);
    expect(now).toHaveLength(1);
    expect(now[0].by).toEqual(before.by);
    expect(now[0].recipe.title).toBe(before.recipe.title);
    expect(viewTitles(s.doc)).toHaveLength(1);
    expect(run("check").problems).toEqual([]);
    run("undo");
    expect(framingsOf(s.doc)[0].members).toHaveLength(before.members.length);
  });

  test("stays a framing plan when it is saved and read back from a DXF", () => {
    const { s, run } = house(box);
    run("draw.roof", porch);
    run("draw.framing");
    const { recipe } = framingsOf(s.doc)[0];
    const back = (parseDocument(serializeDocument(s.doc)) as Any).doc as CadDocument;
    expect(framingsOf(back)[0].recipe).toEqual(recipe);
    expect(framingsOf(importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc)[0].recipe.made).toBe(recipe.made);
  });

  test("says why it can't", () => {
    const { s, run } = house(box);
    expect(execute(s, "draw.framing", {})).toMatchObject({ ok: false, error: { code: "no_result", message: expect.stringContaining("draw.roof") } });
    run("draw.roof");
    expect(execute(s, "draw.framing", { spacing: 10 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "draw.framing", { roof: "gone" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("a damaged recipe is dropped", () => {
    const good = { frame: "trusses" as const, spacing: 600, notes: true, origin: { x: 0, y: 0 }, foot: { x: 0, y: -900 }, shapes: 9, made: "a", roof: "" };
    expect(readFraming(good)).toEqual(good);
    for (const bad of [null, {}, { ...good, frame: "x" }, { ...good, spacing: 0 }, { ...good, origin: null }, { ...good, notes: 1 }]) expect(readFraming(bad)).toBeNull();
  });
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("draws it in one step", async () => {
    await runAgentTool("new_drawing", { type: "building", units: "mm" }, host);
    await runAgentTool("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }, host);
    await expect(runAgentTool("draw_framing", {}, host)).rejects.toThrow("draw_roof");
    await runAgentTool("draw_roof", {}, host);
    const r = JSON.stringify(await runAgentTool("draw_framing", { frame: "rafters" }, host));
    expect(r).toContain("roof framing plan");
    expect(r).not.toContain("draw.");
    expect(framingsOf(S().doc)[0].recipe.frame).toBe("rafters");
  });

  test("shed roof framing aligns bay span with the slope and rejects trusses", async () => {
    await runAgentTool("new_drawing", { type: "building", units: "mm" }, host);
    await runAgentTool("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }, host);
    await runAgentTool("draw_roof", { form: "shed", high: "left", degrees: 15 }, host);
    await expect(runAgentTool("draw_framing", { frame: "trusses" }, host)).rejects.toThrow(/shed roof/);
    await runAgentTool("draw_framing", {}, host);
    const roof = roofsOf(S().doc)[0];
    const plan = framingSet(S().doc, roof)!.plan({ frame: "rafters", spacing: 600, notes: true });
    expect(plan.bays[0].run).toBe("x");
    expect(plan.bays[0].span).toBeGreaterThan(5900);
  });
});
