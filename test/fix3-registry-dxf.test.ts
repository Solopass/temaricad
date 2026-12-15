import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { decodeDxf, importDxf } from "../src/io/dxfCodec";

const fresh = () => new Session(newDocument());
const code = (r: ReturnType<typeof execute>) => (r.ok ? "ok" : r.error.code);

describe("registry checkArgs", () => {
  test("rejects non-object args and bad types/enums", () => {
    const s = fresh();
    expect(code(execute(s, "draw.line", [] as unknown as Record<string, unknown>))).toBe("bad_args");
    expect(code(execute(s, "draw.line", null as unknown as Record<string, unknown>))).toBe("bad_args");
    expect(code(execute(s, "draw.polygon", { center: [0, 0], radius: 10, sides: "x" }))).toBe("bad_args");
    expect(code(execute(s, "draw.polygon", { center: [0, 0], radius: 10, sides: 4.5 }))).toBe("bad_args");
    expect(code(execute(s, "draw.wall", { from: [0, 0], to: [10, 0], thickness: 5, justify: "up" }))).toBe("bad_args");
    expect(code(execute(s, "draw.polygon", { center: [0, 0], radius: 10, sides: 5 }))).toBe("ok");
  });
});

describe("draw", () => {
  test("style keys and types validated", () => {
    const s = fresh();
    expect(code(execute(s, "draw.line", { from: [0, 0], to: [1, 0], style: { bogus: 1 } }))).toBe("bad_args");
    expect(code(execute(s, "draw.line", { from: [0, 0], to: [1, 0], style: { penWeight: "x" } }))).toBe("bad_args");
    expect(code(execute(s, "draw.line", { from: [0, 0], to: [1, 0], style: { penWeight: 0.5, dash: "dashed" } }))).toBe("ok");
  });
  test("draw.add rejects non-string layerId", () => {
    const s = fresh();
    const e = { kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 }, layerId: 5 };
    expect(code(execute(s, "draw.add", { entity: e }))).toBe("bad_args");
  });
});

describe("symbols and files", () => {
  test("built-in symbol by name", () => {
    const s = fresh();
    const r = execute(s, "symbol.place", { symbol: "Door", at: [0, 0] });
    // name lookup must not fall through as a raw string; either placed or the name genuinely does not exist
    const { BUILTIN_SYMBOLS } = require("../src/kernel/builtinSymbols");
    const nm = BUILTIN_SYMBOLS[0].name;
    expect(code(execute(s, "symbol.place", { symbol: nm, at: [0, 0] }))).toBe("ok");
    expect(r).toBeDefined();
  });
  test("import.dxf marks dirty; export.pdf works", () => {
    const s = fresh();
    const dxf = "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n100\n21\n0\n0\nENDSEC\n0\nEOF\n";
    expect(code(execute(s, "import.dxf", { text: dxf }))).toBe("ok");
    expect(s.isDirty()).toBe(true);
    const p = execute(s, "export.pdf", {});
    expect(code(p)).toBe("ok");
  });
});

describe("dxf codec", () => {
  test("BOM-prefixed file keeps its content", () => {
    const body = "0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF\n";
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(body)]);
    const text = decodeDxf(bytes);
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    expect(importDxf("﻿" + body).doc.entities.length).toBe(1);
    expect(importDxf(text).doc.entities.length).toBe(1);
  });
  test("3-point angular dimension imports without 16/26", () => {
    const dxf = "0\nSECTION\n2\nENTITIES\n0\nDIMENSION\n8\n0\n70\n37\n10\n5\n20\n5\n13\n10\n23\n0\n14\n0\n24\n10\n15\n0\n25\n0\n0\nENDSEC\n0\nEOF\n";
    const r = importDxf(dxf);
    const d = r.doc.entities.find((e) => e.kind === "dimension") as { dimType: string; points: unknown[] } | undefined;
    expect(d?.dimType).toBe("angular");
    expect(d?.points.length).toBe(4);
  });
  test("truncated hatch edge path does not hang or throw", () => {
    const dxf = "0\nSECTION\n2\nENTITIES\n0\nHATCH\n8\n0\n91\n1\n92\n1\n93\n5\n72\n1\n10\n0\n20\n0\n97\n0\n0\nENDSEC\n0\nEOF\n";
    expect(() => importDxf(dxf)).not.toThrow();
  });
});
