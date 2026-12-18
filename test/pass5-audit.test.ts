// Pass-5 audit: dynamic lengthen at an arc's centre, DXF bulge overflow / ATTRIB justification /
// blank TEXT / zero MTEXT direction / blank MLEADER label, and doc.set prototype-key standards.
import { describe, expect, test } from "bun:test";
import { lengthenArc, lengthenPolyline } from "../src/kernel/lengthen";
import { importDxf } from "../src/io/dxfCodec";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { run } from "../src/cli/run";
import type { ArcEntity, Entity, PolylineEntity } from "../src/kernel/types";

const raw = (...pairs: (string | number)[]) => pairs.map(String).join("\n");
const dxf = (body: string, blocks = "") =>
  `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n${blocks}0\nSECTION\n2\nENTITIES\n${body}\n0\nENDSEC\n0\nEOF\n`;
const imp = (body: string, blocks = "") => importDxf(dxf(body, blocks), { units: "mm" });
type Text = Extract<Entity, { kind: "text" }>;
const texts = (r: ReturnType<typeof imp>) => r.doc.entities.filter((e) => e.kind === "text") as Text[];

describe("dynamic lengthen with the cursor on the centre", () => {
  const arc: ArcEntity = { id: "a", layerId: "l", kind: "arc", center: { x: 5, y: 5 }, r: 10, start: Math.PI / 4, end: Math.PI };
  test("arc: centre click is refused, not snapped to 0°", () => {
    expect(lengthenArc(arc, "end", "dynamic", 0, { x: 5, y: 5 })).toBeNull();
    expect(lengthenArc(arc, "start", "dynamic", 0, { x: 5, y: 5 })).toBeNull();
    expect(lengthenArc(arc, "end", "dynamic", 0)).toBeNull();
  });
  test("arc: a normal cursor still lengthens", () => {
    const next = lengthenArc(arc, "end", "dynamic", 0, { x: 5, y: -5 });
    expect(next?.end).toBeCloseTo((3 * Math.PI) / 2, 9);
  });
  test("polyline arc segment: centre click is refused", () => {
    // Semicircle from (0,0) to (10,0), bulge 1: centre (5,0).
    const pl: PolylineEntity = { id: "p", layerId: "l", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], bulges: [1, 0], closed: false };
    expect(lengthenPolyline(pl, "end", "dynamic", 0, { x: 5, y: 0 })).toBeNull();
    expect(lengthenPolyline(pl, "end", "dynamic", 0, { x: 5, y: 5 })).not.toBeNull();
  });
});

describe("DXF import pass-5 edge cases", () => {
  test("HATCH bulged polyline-path edges keep exact arcs with the overflow-safe bulge form", () => {
    // Edge (0,0) -> (10,0) with bulge ±1 is a semicircle of radius 5 about (5,0); bulge -0.5 has r = chord(1/b + b)/4.
    for (const [bulge, cx, cy, rr] of [
      [1, 5, 0, 5],
      [-1, 5, 0, 5],
      [-0.5, 5, -3.75, 6.25],
    ]) {
      const r = imp(raw(0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 1, 92, 2, 72, 1, 73, 1, 93, 3, 10, 0, 20, 0, 42, bulge, 10, 10, 20, 0, 42, 0, 10, 5, 20, 8, 42, 0, 97, 0, 75, 0, 76, 1, 98, 0));
      const poly = r.doc.entities.find((e) => e.kind === "polygon") as { points: { x: number; y: number }[] } | undefined;
      expect(poly).toBeDefined();
      // Every sampled point before (10,0) lies on the circle.
      const onArc = poly!.points.slice(0, poly!.points.findIndex((p) => p.x === 10 && p.y === 0));
      expect(onArc.length).toBeGreaterThan(2);
      for (const p of onArc) expect(Math.hypot(p.x - cx, p.y - cy)).toBeCloseTo(rr, 6);
    }
  });

  test("ATTRIB 74 (vertical justification) maps to TEXT 73, and 73 (field length) is ignored", () => {
    const blocks = raw("0", "SECTION", 2, "BLOCKS", 0, "BLOCK", 8, "0", 2, "B", 70, 0, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0, 0, "ENDBLK", 0, "ENDSEC") + "\n";
    const attrib = (extra: (string | number)[]) =>
      raw(0, "INSERT", 8, "0", 2, "B", 66, 1, 10, 0, 20, 0, 0, "ATTRIB", 8, "0", 10, 1, 20, 2, 11, 7, 21, 8, 40, 2.5, 1, "TAG", 2, "T", 70, 0, ...extra, 0, "SEQEND");
    // Field length 5 alone: left-aligned baseline text, so the insertion point (10/20) is used.
    const onlyLen = texts(imp(attrib([73, 5]), blocks));
    expect(onlyLen).toHaveLength(1);
    expect(onlyLen[0].position).toEqual({ x: 1, y: 2 });
    // Vertical justification 2 (middle) via 74: the alignment point (11/21) is used.
    const vert = texts(imp(attrib([74, 2]), blocks));
    expect(vert).toHaveLength(1);
    expect(vert[0].position).toEqual({ x: 7, y: 8 });
  });

  test("a blank TEXT is skipped, not imported as an empty entity", () => {
    const r = imp(raw(0, "TEXT", 8, "0", 10, 0, 20, 0, 40, 2.5, 1, "   ") + "\n" + raw(0, "TEXT", 8, "0", 10, 0, 20, 0, 40, 2.5, 1, ""));
    expect(texts(r)).toHaveLength(0);
    expect(r.counts.TEXT).toBeUndefined();
    expect(r.warnings.join(" ")).toContain("2 TEXT");
  });

  test("MTEXT with a zero-length 11/21 direction falls back to group 50", () => {
    const r = imp(raw(0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, 2.5, 11, 0, 21, 0, 50, 90, 1, "hi"));
    expect(texts(r)[0].rotation).toBeCloseTo(Math.PI / 2, 9);
    const dir = imp(raw(0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, 2.5, 11, 0, 21, 1, 50, 0, 1, "hi"));
    expect(texts(dir)[0].rotation).toBeCloseTo(Math.PI / 2, 9);
  });

  const mleader = (label: string, extra: (string | number)[] = []) =>
    raw(0, "MLEADER", 8, "0", ...extra, 300, "CONTEXT_DATA{", 40, 1, 304, label, 12, 3, 22, 4, 302, "LEADER{", 304, "LEADER_LINE{", 10, 0, 20, 0, 10, 2, 20, 2, 305, "}", 303, "}", 301, "}");

  test("MLEADER with a blank label makes no empty text", () => {
    const r = imp(mleader("\\P "));
    expect(texts(r)).toHaveLength(0);
    expect(r.doc.entities.filter((e) => e.kind === "polyline")).toHaveLength(1);
  });

  test("MLEADER label text keeps the entity's colour style", () => {
    const r = imp(mleader("Note", [62, 1]));
    const t = texts(r);
    expect(t).toHaveLength(1);
    expect(t[0].text).toBe("Note");
    const pl = r.doc.entities.find((e) => e.kind === "polyline")!;
    expect(pl.style?.color).toBeDefined();
    expect(t[0].style?.color).toBe(pl.style?.color);
  });
});

describe("doc.set standard", () => {
  test("prototype keys are rejected", () => {
    for (const bad of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
      const s = new Session(newDocument());
      const before = s.doc.standard;
      const r = execute(s, "doc.set", { standard: bad });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("bad_args");
      expect(s.doc.standard).toBe(before);
    }
  });
  test("CLI new --standard constructor exits 2 with bad_args", () => {
    const r = run(["new", "/tmp/pass5-never-written.tcad", "--standard", "constructor", "--dry-run", "--format", "json"]);
    expect(r.code).toBe(2);
    expect(r.stdout + r.stderr).toContain("bad_args");
  });
});
