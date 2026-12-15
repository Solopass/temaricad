import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { exportDxf } from "../src/io/dxfCodec";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import type { Entity } from "../src/kernel/types";

const pairs = (dxf: string) => {
  const l = dxf.split("\r\n");
  const o: [string, string][] = [];
  for (let i = 0; i + 1 < l.length; i += 2) o.push([l[i].trim(), l[i + 1]]);
  return o;
};

describe("DXF number formatting", () => {
  test("integer group codes have no decimal point; large coordinates keep precision", () => {
    const doc = newDocument();
    doc.entities = [{ id: "p", layerId: doc.layers[0].id, kind: "line", a: { x: 1e9 + 0.5, y: 0 }, b: { x: 10, y: 20 } } as unknown as Entity];
    const ps = pairs(exportDxf(doc, {}));
    for (const [c, v] of ps) {
      const n = +c;
      if ((n >= 60 && n <= 79) || (n >= 90 && n <= 99) || (n >= 170 && n <= 179) || (n >= 270 && n <= 299) || (n >= 370 && n <= 389)) expect(/^-?\d+$/.test(v)).toBe(true);
    }
    expect(ps.some(([c, v]) => c === "10" && Math.abs(+v) > 9e6 && v.includes("."))).toBe(true);
  });
});

describe("empty style strings", () => {
  test("layer.add/set and style drop empty color/dash/fill", () => {
    const s = new Session(newDocument());
    execute(s, "layer.add", { name: "A", color: "", dash: "" });
    const l = s.doc.layers.find((x) => x.name === "A")!;
    expect(l.color).toBeUndefined();
    execute(s, "layer.set", { layer: "A", color: "#f00" });
    execute(s, "layer.set", { layer: "A", color: "" });
    expect(s.doc.layers.find((x) => x.name === "A")!.color).toBeUndefined();
    execute(s, "draw.line", { id: "l1", from: [0, 0], to: [10, 0], style: { color: "", penWeight: 0.5 } });
    expect(s.doc.entities[0].style?.color).toBeUndefined();
    execute(s, "style", { ids: ["l1"], color: "#00f" });
    execute(s, "style", { ids: ["l1"], color: "" });
    expect(s.doc.entities[0].style?.color).toBeUndefined();
  });
});

describe("source-level guards", () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  test("render uses || for color fallbacks and closes only filled arrows", () => {
    const r = src("canvas/render.ts");
    expect(r).not.toMatch(/style\?\.color \?\?/);
    expect(r).toMatch(/if \(g\.filledArrows\) \{\s*ctx\.closePath\(\)/);
  });
  test("guide headings of any level are consumed", () => {
    expect(src("components/GuideDialog.tsx")).toContain("#{1,6}");
  });
  test("inches stay inches at 12in+", () => {
    expect(src("components/Rulers.tsx")).toContain('units === "architectural" && inches >= 12');
  });
  test("controller tracks commandPoints separately from anchors", () => {
    const c = src("canvas/controller.ts");
    expect(c).toContain("commandPoints");
    expect(c).toContain("for (const a of this.commandPoints)");
  });
});
