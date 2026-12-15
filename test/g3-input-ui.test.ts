import { describe, expect, test } from "bun:test";
import { parseCall } from "../src/api/lineSyntax";
import { getCommand } from "../src/api/commands";
import { SHORTCUTS } from "../src/input/keymap";
import { readFileSync } from "node:fs";

describe("lineSyntax", () => {
  test("hyphenated command names parse", () => {
    expect(parseCall("to-layer ids=a layer=b")?.name).toBe("to-layer");
  });
  test("escaped quotes inside quoted values", () => {
    const c = parseCall('draw.text at=0,0 text="say \\"hi\\" now" height=5');
    expect(c?.args.text).toBe('say "hi" now');
    expect(c?.args.height).toBe(5);
  });
  test("zero-argument commands need the registry predicate", () => {
    expect(parseCall("undo")).toBeNull();
    expect(parseCall("undo", () => true)).toEqual({ name: "undo", args: {} });
  });
  test("one-comma registry calls parse as calls, not points", () => {
    const c = parseCall("draw.circle center=100,50 r=24", (n) => !!getCommand(n));
    expect(c?.name).toBe("draw.circle");
    expect(c?.args).toEqual({ center: "100,50", r: 24 });
    expect(getCommand("draw.circle")).toBeTruthy();
  });
});

describe("keymap", () => {
  const key = (c: { key: string; mod?: boolean; alt?: boolean; shift?: boolean }) => `${c.key}|${!!c.mod}|${!!c.alt}|${!!c.shift}`;
  test("no two shortcuts share a chord", () => {
    const seen = new Map<string, string>();
    for (const s of SHORTCUTS) {
      const k = key(s.chord);
      expect(seen.has(k) ? `${s.id} duplicates ${seen.get(k)}` : "").toBe("");
      seen.set(k, s.id);
    }
  });
  test("rulers dialog is Alt+Shift+R and guide agrees", () => {
    const sheet = SHORTCUTS.find((s) => s.id === "layout.sheet")!;
    expect(sheet.chord).toEqual({ key: "r", alt: true, shift: true });
    expect(readFileSync("src/guide/GUIDE.md", "utf8")).toContain("Rulers & Drawing Size (`Alt+Shift+R`)");
  });
});

test("menubar no longer clips dropdowns", () => {
  expect(readFileSync("src/index.css", "utf8")).not.toMatch(/\[data-menubar\]\s*\{[^}]*overflow/);
});
