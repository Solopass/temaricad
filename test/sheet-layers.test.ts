// One drawing on several sheets, each with its own layers: layout.add, viewport.add and viewport.set with `only`.
import { expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";

const setUp = () => {
  const s = new Session(newDocument());
  const run = (name: string, args: object = {}) => {
    const r = execute(s, name, args as any);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  for (const n of ["Walls", "Wiring", "Pipes"]) run("layer.add", { id: n.toLowerCase(), name: n });
  run("draw.rect", { from: [0, 0], to: [4000, 3000], layer: "walls" });
  const hidden = (name: string, i = 0) => Object.entries(s.doc.layouts!.find((l) => l.name === name)!.viewports[i].layerOverrides ?? {}).filter(([, o]) => o.frozen).map(([id]) => id).sort();
  const others = (...keep: string[]) => s.doc.layers.map((l) => l.id).filter((id) => !keep.includes(id)).sort();
  return { s, run, hidden, others };
};

test("a sheet shows only the layers it is told to", () => {
  const { run, hidden, others } = setUp();
  run("layout.add", { name: "E-101", only: ["Walls", "wiring"] });
  expect(hidden("E-101")).toEqual(others("walls", "wiring"));
  run("viewport.layer", { layout: "E-101", layer: "walls", color: "#999999" });
  run("viewport.layer", { layout: "E-101", layer: "pipes", color: "#0000cc" });
  run("viewport.set", { layout: "E-101", only: ["Walls", "Pipes"] });
  expect(hidden("E-101")).toEqual(others("walls", "pipes"));
  const list = run("viewport.layer", { layout: "E-101" }).overrides;
  expect(list.walls).toEqual({ color: "#999999" });
  expect(list.pipes).toEqual({ color: "#0000cc" });
});

test("a second window has layers of its own, and must then be named", () => {
  const { s, run, hidden, others } = setUp();
  run("layout.add", { name: "A" });
  run("viewport.add", { layout: "A", x: 10, y: 10, w: 50, h: 50, center: [0, 0], scale: 48, only: ["Pipes"] });
  expect(hidden("A", 0)).toEqual([]);
  expect(hidden("A", 1)).toEqual(others("pipes"));
  expect(execute(s, "viewport.set", { layout: "A", scale: 96 } as any)).toMatchObject({ ok: false, error: { code: "bad_args" } });
});

test("a layer that isn't there is refused and nothing is added", () => {
  const { s } = setUp();
  expect(execute(s, "layout.add", { name: "A", only: ["Roof"] } as any)).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect(s.doc.layouts ?? []).toEqual([]);
});
