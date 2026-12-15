import { describe, expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { newDocument as newStoreDoc } from "../src/state/useDocumentStore";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { Relay } from "../src/bridge/relay";
import type { Entity } from "../src/kernel/types";

describe("dimension text override newlines", () => {
  test("round-trips and keeps pair alignment", () => {
    const doc = newStoreDoc();
    doc.entities = [{ id: "d", layerId: doc.layers[0].id, kind: "dimension", dimType: "aligned", refs: [null, null], points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], linePoint: { x: 5, y: 3 }, textOverride: "a\nb\\c\r" } as Entity];
    const dxf = exportDxf(doc, {});
    const lines = dxf.split("\r\n");
    expect(lines.some((l) => l === "b\\c")).toBe(false);
    const back = importDxf(dxf, { units: doc.units }).doc.entities[0] as Extract<Entity, { kind: "dimension" }>;
    expect(back.textOverride).toBe("a\nb\\c\r");
  });
});

describe("HATCH holes", () => {
  test("all loops are read", () => {
    const loop = (pts: [number, number][]) => ["92", "3", "72", "0", "73", "1", "93", String(pts.length), ...pts.flatMap(([x, y]) => ["10", String(x), "20", String(y)]), "97", "0"];
    const text = ["0", "SECTION", "2", "ENTITIES", "0", "HATCH", "8", "0", "2", "SOLID", "70", "1", "91", "2", ...loop([[0, 0], [10, 0], [10, 10], [0, 10]]), ...loop([[2, 2], [4, 2], [4, 4], [2, 4]]), "75", "1", "76", "1", "98", "0", "0", "ENDSEC", "0", "EOF"].join("\n");
    const e = importDxf(text, { units: "mm" }).doc.entities[0] as Extract<Entity, { kind: "polyline" }>;
    expect(e.kind).toBe("polyline");
    expect(e.holes?.length).toBe(1);
  });
});

describe("registry changed counts", () => {
  test("undo and import.dxf", () => {
    const s = new Session(newDocument());
    execute(s, "draw.line", { from: [0, 0], to: [5, 0] });
    const u = execute(s, "undo");
    expect(u.ok && u.changed).toEqual({ added: 0, removed: 1, replaced: 0 });
    execute(s, "draw.line", { from: [0, 0], to: [5, 0] });
    const dxf = exportDxf(s.state.doc, {});
    const r = execute(s, "import.dxf", { text: dxf });
    expect(r.ok && r.changed.added).toBe(1);
    expect(r.ok && r.changed.removed).toBe(1);
  });
});

describe("relay bye label", () => {
  test("pending failure carries the request label", async () => {
    const r = new Relay({ timeoutMs: 5000 });
    r.hello("w", () => {});
    const p = r.exec({ command: "draw.line", args: {} });
    r.bye("w");
    const env = await p;
    expect(env.ok).toBe(false);
    expect(env.command).toBe("draw.line");
  });
});
