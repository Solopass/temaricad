import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute, describeCommands } from "../src/api/commands";
import { parseCall } from "../src/api/lineSyntax";
import { setHost } from "../src/api/host";
import { storeSession } from "../src/state/storeSession";
import { useDocumentStore } from "../src/state/useDocumentStore";
import { editDimensionText } from "../src/state/dimEdit";
import { confirmDiscard } from "../src/state/fileCommands";

const fresh = () => new Session(newDocument());

describe("Session", () => {
  test("commit, undo, redo and dirty state without a store or a window", () => {
    const s = fresh();
    expect(s.isDirty()).toBe(false);
    execute(s, "draw.line", { id: "l1", from: [0, 0], to: [100, 0] });
    expect(s.doc.entities.length).toBe(1);
    expect(s.isDirty()).toBe(true);
    s.undo();
    expect(s.doc.entities.length).toBe(0);
    expect(s.isDirty()).toBe(false);
    s.redo();
    expect(s.doc.entities.map((e) => e.id)).toEqual(["l1"]);
  });
});

describe("registry: draw", () => {
  test("every draw command creates one entity in one undo step", () => {
    const s = fresh();
    const calls: [string, Record<string, unknown>][] = [
      ["draw.line", { from: [0, 0], to: [10, 10] }],
      ["draw.polyline", { points: [[0, 0], [10, 0], [10, 10]], closed: true }],
      ["draw.rect", { from: [0, 0], to: [100, 50] }],
      ["draw.rect", { center: [0, 0], width: 100, height: 50, rotation: 30 }],
      ["draw.circle", { center: [0, 0], r: 25 }],
      ["draw.arc", { center: [0, 0], r: 25, startDeg: 0, endDeg: 90 }],
      ["draw.ellipse", { center: [0, 0], rx: 30, ry: 10 }],
      ["draw.polygon", { center: [0, 0], radius: 40, sides: 6 }],
      ["draw.wall", { from: [0, 0], to: [3600, 0], thickness: 200 }],
    ];
    for (const [name, args] of calls) {
      const r = execute(s, name, args);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.changed).toEqual({ added: 1, removed: 0, replaced: 0 });
    }
    expect(s.doc.entities.length).toBe(calls.length);
    expect(s.state.undoStack.length).toBe(calls.length);
  });

  test("lengths accept unit text, and rects from corners get centre and size", () => {
    const s = fresh();
    execute(s, "draw.rect", { id: "r", from: ["0", "0"], to: ["2'", "1'"] });
    const r = execute(s, "get", { id: "r" });
    expect(r.ok && (r.data as any).entity).toMatchObject({ kind: "rect", width: 609.6, height: 304.8 });
  });

  test("errors use stable codes and change nothing", () => {
    const s = fresh();
    expect(execute(s, "draw.circle", { center: [0, 0], r: -1 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "draw.circle", { center: [0, 0] })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "draw.circle", { center: [0, 0], r: 1, nope: 1 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "draw.line", { from: [0, 0], to: [1, 1], layer: "missing" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(execute(s, "get", { id: "zzz" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(execute(s, "nope")).toMatchObject({ ok: false, error: { code: "unknown_command" } });
    execute(s, "draw.line", { id: "a", from: [0, 0], to: [1, 1] });
    expect(execute(s, "draw.line", { id: "a", from: [0, 0], to: [1, 1] })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(s.doc.entities.length).toBe(1);
  });

  test("locked layer is refused", () => {
    const s = fresh();
    s.load({ ...s.doc, layers: s.doc.layers.map((l) => ({ ...l, locked: true })) });
    expect(execute(s, "draw.line", { from: [0, 0], to: [1, 1] })).toMatchObject({ ok: false, error: { code: "locked" } });
  });

  test("draw.add takes raw entity JSON", () => {
    const s = fresh();
    expect(execute(s, "draw.add", { entity: { kind: "circle", center: { x: 0, y: 0 }, r: 5 } }).ok).toBe(true);
    expect(execute(s, "draw.add", { entity: { kind: "circle" } }).ok).toBe(false);
  });
});

describe("registry: inspect", () => {
  test("info, list, get, bbox, measure", () => {
    const s = fresh();
    execute(s, "draw.rect", { id: "r", from: [0, 0], to: [100, 50] });
    execute(s, "draw.circle", { id: "c", center: [500, 0], r: 10 });
    const info = execute(s, "doc.info");
    expect(info.ok && (info.data as any)).toMatchObject({ entityCount: 2, kinds: { rect: 1, circle: 1 } });
    const all = execute(s, "list");
    expect(all.ok && (all.data as any).total).toBe(2);
    const rects = execute(s, "list", { kind: "rect" });
    expect(rects.ok && (rects.data as any).entities.map((e: any) => e.id)).toEqual(["r"]);
    const near = execute(s, "list", { bbox: [400, -50, 600, 50] });
    expect(near.ok && (near.data as any).entities.map((e: any) => e.id)).toEqual(["c"]);
    const bb = execute(s, "bbox", { ids: ["r"] });
    expect(bb.ok && (bb.data as any).bbox).toEqual([0, 0, 100, 50]);
    const m = execute(s, "measure", { id: "r" });
    expect(m.ok && (m.data as any).area.mm2).toBeCloseTo(5000, 6);
    const d = execute(s, "measure", { from: [0, 0], to: [3, 4] });
    expect(d.ok && (d.data as any).distance.mm).toBe(5);
    expect(execute(s, "measure", {}).ok).toBe(false);
  });

  test("read-only commands leave no undo step", () => {
    const s = fresh();
    execute(s, "doc.info");
    expect(s.state.undoStack.length).toBe(0);
  });

  test("schema lists every command with a schema", () => {
    const all = describeCommands();
    expect(all.length).toBeGreaterThanOrEqual(14);
    for (const c of all) expect((c.args as any).type).toBe("object");
  });
});

describe("store session and command-line syntax", () => {
  test("registry commands run on the app's document as one undo step", () => {
    const ds = useDocumentStore.getState();
    ds.load(newDocument());
    const r = execute(storeSession, "draw.circle", { id: "x", center: [0, 0], r: 10 });
    expect(r.ok).toBe(true);
    expect(useDocumentStore.getState().doc.entities.map((e) => e.id)).toEqual(["x"]);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.entities.length).toBe(0);
  });

  test("parseCall", () => {
    expect(parseCall("draw.circle center=100,50 r=24 id=c1")).toEqual({ name: "draw.circle", args: { center: "100,50", r: 24, id: "c1" } });
    expect(parseCall('draw.rect from=[0,0] to=[10, 5] cornerRadius="3/16"')).toEqual({ name: "draw.rect", args: { from: [0, 0], to: [10, 5], cornerRadius: "3/16" } });
    expect(parseCall("doc.info")).toEqual({ name: "doc.info", args: {} });
    expect(parseCall("LINE")).toBeNull();
    expect(parseCall("100,50")).toBeNull();
    expect(parseCall("draw.line oops")).toBeNull();
  });
});

describe("host", () => {
  test("state code asks the host, not window", async () => {
    const restore = setHost({ confirm: () => false, prompt: () => "TEXT" });
    try {
      const ds = useDocumentStore.getState();
      ds.load(newDocument());
      execute(storeSession, "draw.line", { from: [0, 0], to: [1, 1] });
      expect(useDocumentStore.getState().isDirty()).toBe(true);
      expect(await confirmDiscard("continue")).toBe(false);
      useDocumentStore.getState().setSelection([]);
      editDimensionText(); // nothing selected: no prompt, no change
    } finally {
      restore();
    }
    expect(await confirmDiscard("continue")).toBe(true); // no window: default host agrees
  });
});
