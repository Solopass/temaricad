import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { execute } from "../src/api/commands";
import { storeSession } from "../src/state/storeSession";
import { titleBlockLocal } from "../src/state/titleBlock";

const store = () => useDocumentStore.getState();
const run = (name: string, args: Record<string, unknown> = {}) => {
  const r = execute(storeSession, name, args);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const shown = (i?: number) => titleBlockLocal(store().doc, i === undefined ? null : store().doc.layouts![i]).texts[3].str;
const svg = (args: Record<string, unknown>) => run("export.svg", args).content as string;

beforeEach(() => {
  store().load(newDocument()); // active layer at 1:48
  run("draw.line", { from: [0, 0], to: [5000, 3000] });
  run("layout.add", { name: "A", scale: 50 });
});

describe("title block scale", () => {
  test("a layout shows its own scale; model space keeps the active layer's", () => {
    expect([shown(0), shown()]).toEqual(["1:50", `1/4" = 1'-0"`]);
    expect(svg({ layout: "A" })).toContain(">1:50<");
  });

  test("a site plan says how many feet an inch is", () => {
    run("layout.add", { name: "Site", scale: 120 });
    run("layout.add", { name: "Between", scale: 125 });
    expect([shown(1), shown(2)]).toEqual([`1" = 10'`, "1:125"]);
  });

  test("the largest viewport decides, whatever order they are in", () => {
    run("viewport.add", { layout: "A", x: 10, y: 40, w: 50, h: 40, center: [0, 0], scale: 5 });
    const [l] = store().doc.layouts!;
    expect(shown(0)).toBe("1:50");
    store().commit({ label: "swap", ops: [{ op: "docProps", before: { layouts: [l] }, after: { layouts: [{ ...l, viewports: [...l.viewports].reverse() }] } }] });
    expect(shown(0)).toBe("1:50");
  });

  test("a typed scale still wins", () => {
    run("doc.titleBlock", { scale: "As noted" });
    expect([shown(0), shown()]).toEqual(["As noted", "As noted"]);
  });
});

describe("sheets without anything to scale", () => {
  test("a cover and a sheet of schedules give no scale, until something is drawn there", () => {
    run("draw.table", { rows: [["SHEET", "TITLE"], ["A-101", "FLOOR PLAN"]], lines: "grid", at: [100000, 5000] });
    run("draw.text", { text: "SMALL HOUSE", at: [100000, 7000] });
    run("draw.solids", { at: [104000, 0], solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 1000, d: 1000, h: 1000 }] });
    run("layout.add", { name: "Cover", scale: 50, center: [103000, 4000] });
    run("draw.circle", { center: [102000, 7000], r: 200 });
    expect(shown(1)).toBe("");
    expect(shown(0)).toBe("1:50");
    run("draw.line", { from: [100000, 0], to: [101000, 0] });
    expect(shown(1)).toBe("1:50");
    run("undo");
    run("doc.titleBlock", { scale: "NONE" });
    expect(shown(1)).toBe("NONE");
  });
});
