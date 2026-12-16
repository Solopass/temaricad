// Built-in architectural fixture symbols.
import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { BUILTIN_SYMBOLS, FIXTURE_SYMBOLS } from "../src/kernel/builtinSymbols";

describe("fixture symbols", () => {
  test("every fixture has geometry and a unique id", () => {
    const ids = BUILTIN_SYMBOLS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const n of ["tub", "toilet", "vanity", "stove", "fridge", "sink", "bed", "outlet", "switch", "light"]) {
      expect(ids).toContain(`builtin:${n}`);
    }
    for (const d of FIXTURE_SYMBOLS) expect(d.entities.length).toBeGreaterThan(0);
  });

  test("symbol.list shows them and symbol.place places them by name", () => {
    const s = new Session(newDocument());
    const list = execute(s, "symbol.list", {}) as unknown as { data: { symbols: { id: string; name: string }[] } };
    expect(list.data.symbols.some((d) => d.name === "Bathtub")).toBe(true);
    const r = execute(s, "symbol.place", { symbol: "Toilet", at: [1000, 1000] });
    expect(r.ok).toBe(true);
    expect(s.doc.entities.some((e) => e.kind === "symbol" && e.symbolId === "builtin:toilet")).toBe(true);
  });
});
