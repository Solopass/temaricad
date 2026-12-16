import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import { colorFor } from "../src/io/svgExporter";

const mk = () => new Session(newDocument());
const bad = (r: unknown) => expect(r).toMatchObject({ ok: false, error: { code: "bad_args" } });
const rawLine = { kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };

describe("svg color escaping", () => {
  test("colorFor escapes markup and keeps monochrome and hex", () => {
    expect(colorFor('"><script>', { monochrome: false } as never)).toBe("&quot;&gt;&lt;script&gt;");
    expect(colorFor('"><script>', { monochrome: true } as never)).toBe("#000000");
    expect(colorFor("#ff8800", { monochrome: false } as never)).toBe("#ff8800");
  });
  test("export.svg does not emit a malicious color", () => {
    const s = mk();
    execute(s, "draw.line", { id: "a", from: [0, 0], to: [100, 0], style: { color: '"><script>alert(1)</script>' } });
    const r = execute(s, "export.svg", {});
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain("<script>");
  });
});

describe("fill validation", () => {
  test("draw style and style command reject unknown fills, allow clearing", () => {
    const s = mk();
    bad(execute(s, "draw.rect", { id: "r", from: [0, 0], to: [10, 10], style: { fill: "nope" } }));
    expect(execute(s, "draw.rect", { id: "r", from: [0, 0], to: [10, 10], style: { fill: "ansi31" } })).toMatchObject({ ok: true });
    bad(execute(s, "style", { ids: "r", fill: "nope" }));
    expect(execute(s, "style", { ids: "r", fill: "" })).toMatchObject({ ok: true });
    expect(execute(s, "style", { ids: "r", fill: "solid" })).toMatchObject({ ok: true });
    expect(execute(s, "style", { ids: "r", fill: null })).toMatchObject({ ok: true });
    expect(execute(s, "draw.rect", { id: "r2", from: [0, 0], to: [10, 10], style: { fill: "" } })).toMatchObject({ ok: true });
  });
});

describe("draw.add metadata", () => {
  test("rejects malformed tags, groups, style and locked", () => {
    const s = mk();
    for (const extra of [{ tags: 123 }, { tags: "wall" }, { tags: [1] }, { groups: "g" }, { groups: [""] }, { style: "red" }, { style: { fill: "nope" } }, { locked: "yes" }]) {
      bad(execute(s, "draw.add", { entity: { ...rawLine, ...extra } }));
    }
    expect(s.doc.entities.length).toBe(0);
  });
  test("accepts valid and absent metadata", () => {
    const s = mk();
    expect(execute(s, "draw.add", { entity: rawLine })).toMatchObject({ ok: true });
    expect(execute(s, "draw.add", { entity: { ...rawLine, id: "t", tags: ["wall"], groups: ["g"], locked: false, style: { color: "#f00" } } })).toMatchObject({ ok: true });
    expect(execute(s, "draw.add", { entity: { ...rawLine, id: "e", tags: [], style: {} } })).toMatchObject({ ok: true });
    const e = s.doc.entities.find((x) => x.id === "e")!;
    expect(e.tags).toBeUndefined();
    expect(e.style).toBeUndefined();
  });
});

describe("symbol.make validation", () => {
  test("rejects blank name, empty id and built-in id", () => {
    const s = mk();
    execute(s, "draw.line", { id: "a", from: [0, 0], to: [100, 0] });
    bad(execute(s, "symbol.make", { ids: "a", name: "   " }));
    bad(execute(s, "symbol.make", { ids: "a", name: "ok", id: "" }));
    bad(execute(s, "symbol.make", { ids: "a", name: "ok", id: BUILTIN_SYMBOLS[0].id }));
    expect(s.doc.symbols.length).toBe(0);
    expect(execute(s, "symbol.make", { ids: "a", name: "  Mine  " })).toMatchObject({ ok: true });
    expect(s.doc.symbols[0].name).toBe("Mine");
  });
});
